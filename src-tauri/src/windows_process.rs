//! Windows process containment with the original primary-thread handle retained.
//! Only the three intended pipe endpoints are inherited by the suspended child.
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    mem::{size_of, zeroed},
    os::windows::{ffi::OsStrExt, io::FromRawHandle},
    path::Path,
};
use windows_sys::Win32::{
    Foundation::*,
    Security::SECURITY_ATTRIBUTES,
    System::{JobObjects::*, Pipes::CreatePipe, Threading::*},
};

fn error() -> String {
    std::io::Error::last_os_error().to_string()
}
struct Handle(HANDLE);
unsafe impl Send for Handle {}
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}
impl Handle {
    fn file(self) -> File {
        let raw = self.0;
        std::mem::forget(self);
        unsafe { File::from_raw_handle(raw) }
    }
}
fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}
fn command_line(exe: &str, args: &[String]) -> Result<Vec<u16>, String> {
    if exe.is_empty() || exe.contains('\0') || args.iter().any(|a|a.contains('\0')) {
        return Err("Executable and arguments must not contain NUL".into());
    }
    let command=std::iter::once(exe).chain(args.iter().map(String::as_str)).map(quote).collect::<Vec<_>>().join(" ");
    let command=wide(OsStr::new(&command));
    if command.len()>32767 {return Err("Windows command line exceeds 32767 UTF-16 units".into());}
    Ok(command)
}
fn pipe() -> Result<(Handle, Handle), String> {
    unsafe {
        let sa = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: std::ptr::null_mut(),
            bInheritHandle: 1,
        };
        let mut read = std::ptr::null_mut();
        let mut write = std::ptr::null_mut();
        if CreatePipe(&mut read, &mut write, &sa, 0) == 0 {
            return Err(error());
        }
        Ok((Handle(read), Handle(write)))
    }
}
fn parent_only(handle: &Handle) -> Result<(), String> {
    if unsafe { SetHandleInformation(handle.0, HANDLE_FLAG_INHERIT, 0) } == 0 {
        Err(error())
    } else {
        Ok(())
    }
}

// Microsoft C-runtime argv quoting. No shell or textual command expansion is used.
pub fn quote(arg: &str) -> String {
    let mut out = String::from("\"");
    let mut slashes = 0;
    for ch in arg.chars() {
        if ch == '\\' {
            slashes += 1;
            continue;
        }
        if ch == '"' {
            out.push_str(&"\\".repeat(slashes * 2 + 1));
            out.push('"');
        } else {
            out.push_str(&"\\".repeat(slashes));
            out.push(ch);
        }
        slashes = 0;
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
}
struct Attributes {
    buffer: Vec<usize>,
    initialized: bool,
}
impl Attributes {
    fn ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.buffer.as_mut_ptr().cast()
    }
    fn new(handles: &[HANDLE]) -> Result<Self, String> {
        unsafe {
            let mut bytes = 0;
            InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut bytes);
            if bytes == 0 {
                return Err(error());
            }
            let mut this = Self {
                buffer: vec![0; bytes.div_ceil(size_of::<usize>())],
                initialized: false,
            };
            if InitializeProcThreadAttributeList(this.ptr(), 1, 0, &mut bytes) == 0 {
                return Err(error());
            }
            this.initialized = true;
            if UpdateProcThreadAttribute(
                this.ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr().cast(),
                std::mem::size_of_val(handles),
                std::ptr::null_mut(),
                std::ptr::null(),
            ) == 0
            {
                return Err(error());
            }
            Ok(this)
        }
    }
}
impl Drop for Attributes {
    fn drop(&mut self) {
        if self.initialized {
            unsafe {
                DeleteProcThreadAttributeList(self.ptr());
            }
        }
    }
}

pub struct Child {
    process: Handle,
    pub stdin: Option<File>,
    pub stdout: Option<File>,
    pub stderr: Option<File>,
}
impl Child {
    pub fn id(&self) -> u32 {
        unsafe { GetProcessId(self.process.0) }
    }
    fn code(&self) -> Result<i32, String> {
        let mut code = 0;
        if unsafe { GetExitCodeProcess(self.process.0, &mut code) } == 0 {
            Err(error())
        } else {
            Ok(code as i32)
        }
    }
    pub fn wait(&mut self) -> Result<i32, String> {
        if unsafe { WaitForSingleObject(self.process.0, INFINITE) } == WAIT_OBJECT_0 {
            self.code()
        } else {
            Err(error())
        }
    }
    pub fn try_wait(&mut self) -> Result<Option<i32>, String> {
        match unsafe { WaitForSingleObject(self.process.0, 0) } {
            WAIT_OBJECT_0 => self.code().map(Some),
            WAIT_TIMEOUT => Ok(None),
            _ => Err(error()),
        }
    }
}
pub struct Job(Handle);
impl Job {
    pub fn new() -> Result<Self, String> {
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(error());
            }
            let this = Self(Handle(raw));
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
            {
                return Err(error());
            }
            Ok(this)
        }
    }
    pub fn spawn(
        &self,
        exe: &str,
        args: &[String],
        cwd: &Path,
        runtime_dir: Option<&Path>,
    ) -> Result<Child, String> {
        let mut command=command_line(exe,args)?;
        unsafe {
            let (stdin_read, stdin_write) = pipe()?;
            let (stdout_read, stdout_write) = pipe()?;
            let (stderr_read, stderr_write) = pipe()?;
            parent_only(&stdin_write)?;
            parent_only(&stdout_read)?;
            parent_only(&stderr_read)?;
            let handles = [stdin_read.0, stdout_write.0, stderr_write.0];
            let mut attributes = Attributes::new(&handles)?;
            let mut startup: STARTUPINFOEXW = zeroed();
            startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = stdin_read.0;
            startup.StartupInfo.hStdOutput = stdout_write.0;
            startup.StartupInfo.hStdError = stderr_write.0;
            startup.lpAttributeList = attributes.ptr();
            let mut environment: Vec<(OsString, OsString)> = std::env::vars_os().collect();
            let mut set = |name: &str, value: OsString| {
                environment.retain(|(k, _)| !k.to_string_lossy().eq_ignore_ascii_case(name));
                environment.push((name.into(), value));
            };
            set("PYTHONIOENCODING", "utf-8".into());
            set("PYTHONUTF8", "1".into());
            set("PYTHONDONTWRITEBYTECODE", "1".into());
            // Probing/using a launcher must not silently download a Python runtime.
            set("PYTHON_MANAGER_AUTOMATIC_INSTALL", "false".into());
            // GNU tools must not depend on the controller's locale to create
            // temporary objects below a Unicode/space-containing working path.
            // set() replaces environment names case-insensitively on Windows.
            set("LANG", "C.UTF-8".into());
            set("LC_ALL", "C.UTF-8".into());
            set("LC_CTYPE", "C.UTF-8".into());
            let temp_dir = std::path::absolute(cwd).map_err(|e| e.to_string())?;
            set("TEMP", temp_dir.as_os_str().to_owned());
            set("TMP", temp_dir.as_os_str().to_owned());
            set("TMPDIR", temp_dir.as_os_str().to_owned());
            let mut paths = vec![];
            if let Some(dir) = runtime_dir.filter(|p| !p.as_os_str().is_empty()) {
                paths.push(dir.to_path_buf())
            }
            if let Some(path) = std::env::var_os("PATH") {
                paths.extend(std::env::split_paths(&path));
            }
            set(
                "PATH",
                std::env::join_paths(paths).map_err(|e| e.to_string())?,
            );
            environment.sort_by_key(|(k, _)| k.to_string_lossy().to_uppercase());
            let mut block = Vec::new();
            for (key, value) in environment {
                block.extend(key.encode_wide());
                block.push('=' as u16);
                block.extend(value.encode_wide());
                block.push(0);
            }
            block.push(0);
            let application = wide(OsStr::new(exe));
            let directory = wide(cwd.as_os_str());
            let mut pi: PROCESS_INFORMATION = zeroed();
            if CreateProcessW(
                application.as_ptr(),
                command.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
                CREATE_SUSPENDED
                    | CREATE_NO_WINDOW
                    | CREATE_UNICODE_ENVIRONMENT
                    | EXTENDED_STARTUPINFO_PRESENT,
                block.as_ptr().cast(),
                directory.as_ptr(),
                &startup.StartupInfo,
                &mut pi,
            ) == 0
            {
                return Err(format!("Tool launch failed: {}", error()));
            }
            let process = Handle(pi.hProcess);
            let primary = Handle(pi.hThread);
            // pi.hThread is the original primary thread, not a racy enumeration of all threads.
            if AssignProcessToJobObject(self.0 .0, process.0) == 0 {
                let e = error();
                TerminateProcess(process.0, 1);
                WaitForSingleObject(process.0, INFINITE);
                return Err(e);
            }
            let previous_suspend_count = ResumeThread(primary.0);
            if previous_suspend_count != 1 {
                self.kill();
                WaitForSingleObject(process.0, INFINITE);
                return Err(format!(
                    "Primary ResumeThread returned {previous_suspend_count}, expected 1"
                ));
            }
            drop(primary);
            drop(stdin_read);
            drop(stdout_write);
            drop(stderr_write);
            Ok(Child {
                process,
                stdin: Some(stdin_write.file()),
                stdout: Some(stdout_read.file()),
                stderr: Some(stderr_read.file()),
            })
        }
    }
    pub fn kill(&self) {
        unsafe {
            TerminateJobObject(self.0 .0, 1);
        }
    }
    pub fn empty(&self) -> bool {
        unsafe {
            let mut info: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = zeroed();
            QueryInformationJobObject(
                self.0 .0,
                JobObjectBasicAccountingInformation,
                &mut info as *mut _ as *mut _,
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                std::ptr::null_mut(),
            ) != 0
                && info.ActiveProcesses == 0
        }
    }
    pub fn peak_memory_bytes(&self) -> Option<u64> {
        unsafe {
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            let ok = QueryInformationJobObject(
                self.0.0,
                JobObjectExtendedLimitInformation,
                (&mut info as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                std::ptr::null_mut(),
            );
            (ok != 0).then_some(info.PeakJobMemoryUsed as u64)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::quote;
    #[test]
    fn command_line_rejects_nul_and_utf16_overflow_before_process_creation() {
        assert!(super::command_line("C:\\tool.exe",&["safe\0hidden".into()]).is_err());
        assert!(super::command_line("C:\\tool\0.exe",&[]).is_err());
        assert!(super::command_line("C:\\tool.exe",&["🐍".repeat(20000)]).is_err());
        assert!(super::command_line("C:\\tool.exe",&["Привет 🐍".into(),String::new()]).is_ok());
    }
    #[test]
    fn argv_quoting() {
        assert_eq!(quote(""), "\"\"");
        assert_eq!(quote("a b"), "\"a b\"");
        assert_eq!(quote("a\"b"), "\"a\\\"b\"");
        assert_eq!(quote("tail\\"), "\"tail\\\\\"");
    }
}
