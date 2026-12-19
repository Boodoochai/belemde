//! Process tree lifetime control in a delegated Linux cgroup v2.
use std::{
    fs::{self, File, OpenOptions},
    io,
    os::{
        fd::{AsRawFd, OwnedFd},
        unix::process::{CommandExt, ExitStatusExt},
    },
    path::{Path, PathBuf},
    process::{self, Command, ExitStatus, Stdio},
    thread,
    time::{Duration, Instant},
};

pub struct Child {
    process: process::Child,
    pub stdin: Option<File>,
    pub stdout: Option<File>,
    pub stderr: Option<File>,
}

fn exit_code(status: ExitStatus) -> i32 {
    status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or_default())
}

impl Child {
    pub fn id(&self) -> u32 {
        self.process.id()
    }

    pub fn wait(&mut self) -> Result<i32, String> {
        self.process.wait().map(exit_code).map_err(|error| error.to_string())
    }

    pub fn try_wait(&mut self) -> Result<Option<i32>, String> {
        self.process.try_wait().map(|status| status.map(exit_code)).map_err(|error| error.to_string())
    }
}

pub struct Job {
    dir: PathBuf,
}

impl Job {
    pub fn new() -> Result<Self, String> {
        let membership = fs::read_to_string("/proc/self/cgroup").map_err(|error| error.to_string())?;
        let parent = membership.lines()
            .find_map(|line| line.strip_prefix("0::/"))
            .ok_or("Для запуска программ на Linux требуется cgroup v2.")?;
        let nonce = getrandom::u64().map_err(|error| error.to_string())?;
        let dir = Path::new("/sys/fs/cgroup").join(parent).join(format!("belemde-{nonce:016x}"));
        fs::create_dir(&dir).map_err(|error| {
            format!("Не удалось создать группу процессов. Запустите belemde через `systemd-run --user --scope -p Delegate=yes`. {error}")
        })?;
        let job = Self { dir };
        for interface in ["cgroup.procs", "cgroup.kill"] {
            OpenOptions::new().write(true).open(job.dir.join(interface))
                .map_err(|error| format!("Интерфейс {interface} недоступен: {error}"))?;
        }
        Ok(job)
    }

    pub fn spawn(
        &self,
        exe: &str,
        args: &[String],
        cwd: &Path,
        runtime_dir: Option<&Path>,
    ) -> Result<Child, String> {
        let membership = OpenOptions::new().write(true).open(self.dir.join("cgroup.procs"))
            .map_err(|error| error.to_string())?;
        let mut command = Command::new(exe);
        command.args(args)
            .current_dir(cwd)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(runtime_dir) = runtime_dir.filter(|path| path.is_absolute()) {
            let paths = std::env::var_os("PATH").unwrap_or_default();
            let path = std::env::join_paths(std::iter::once(runtime_dir.to_owned())
                .chain(std::env::split_paths(&paths))).map_err(|error| error.to_string())?;
            command.env("PATH", path);
        }
        // cgroup.procs interprets zero as the writing process. Assign the child
        // before exec so none of the program's code can run before assignment.
        unsafe {
            command.pre_exec(move || {
                let result = libc::write(membership.as_raw_fd(), b"0".as_ptr().cast(), 1);
                if result == 1 {
                    Ok(())
                } else {
                    Err(io::Error::last_os_error())
                }
            });
        }
        let mut process = command.spawn().map_err(|error| error.to_string())?;
        Ok(Child {
            stdin: process.stdin.take().map(OwnedFd::from).map(File::from),
            stdout: process.stdout.take().map(OwnedFd::from).map(File::from),
            stderr: process.stderr.take().map(OwnedFd::from).map(File::from),
            process,
        })
    }

    pub fn kill(&self) {
        let _ = fs::write(self.dir.join("cgroup.kill"), b"1");
    }

    pub fn empty(&self) -> bool {
        fs::read_to_string(self.dir.join("cgroup.events"))
            .is_ok_and(|events| events.lines().any(|line| line == "populated 0"))
    }

    pub fn peak_memory_bytes(&self) -> Option<u64> {
        fs::read_to_string(self.dir.join("memory.peak")).ok()?.trim().parse().ok()
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        self.kill();
        let until = Instant::now() + Duration::from_millis(500);
        while !self.empty() && Instant::now() < until {
            thread::sleep(Duration::from_millis(5));
        }
        let _ = fs::remove_dir(&self.dir);
    }
}
