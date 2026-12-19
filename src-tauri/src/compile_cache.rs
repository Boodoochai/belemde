//! Conservative MinGW/GCC cache. Every hit rescans include resolution and hashes all source dependencies.
use crate::{runner::{self,Request,hash},storage};
use serde::{Serialize,Deserialize};
use crate::bounded_io::read as read_bounded;
use std::{collections::BTreeMap,fs,path::{Path,PathBuf},sync::atomic::{AtomicBool,Ordering},time::Instant};
#[derive(Serialize,Deserialize)]struct Receipt{format:String,dependencies:BTreeMap<String,String>,link:BTreeMap<String,String>,binary:String,log:String}
pub struct Candidate{key:String,dependencies:BTreeMap<String,String>,root:PathBuf}
fn ordinary(args:&[String])->bool{args.iter().all(|a|a=="-pipe"||a=="-pedantic"||a=="-pedantic-errors"||a=="-pthread"||a=="-s"||a=="-g"||a.starts_with("-std=")||a.starts_with("-O")||a.starts_with("-W")||a.starts_with("-D")||a.starts_with("-U")||a.starts_with("-I")) && args.iter().all(|a|!a.contains('\0')&&!a.starts_with("-Wl,")&&!a.starts_with("-Wp,")&&!a.starts_with("-Wa,"))}
pub fn dependency_words(text:&str)->Option<Vec<String>>{
    let text=text.replace("\\\r\n","").replace("\\\n","");let rest=text.strip_prefix("ide-cache:")?;let mut words=Vec::new();let mut word=String::new();let mut c=rest.chars().peekable();
    while let Some(ch)=c.next(){if ch=='\\'&&c.peek().is_some_and(|c|matches!(c,' '| '\t'|'\\'|'#'|':')){word.push(c.next()?)}else if ch.is_whitespace(){if !word.is_empty(){words.push(std::mem::take(&mut word))}}else{word.push(ch)}}if !word.is_empty(){words.push(word)}Some(words)
}
fn files(dir:&Path,recursive:bool,out:&mut Vec<PathBuf>)->Option<()>{for entry in fs::read_dir(dir).ok()?{let entry=entry.ok()?;let t=entry.file_type().ok()?;if t.is_symlink(){return None}if t.is_dir()&&recursive{files(&entry.path(),true,out)?}else if t.is_file()&&matches!(entry.path().extension().and_then(|s|s.to_str()),Some("a"|"o"|"exe"|"dll"))||t.is_file()&&entry.file_name()=="specs"{out.push(entry.path())}if out.len()>10000{return None}}Some(())}
fn toolchain(exe:&Path,cancel:&AtomicBool)->Option<String>{
    if !exe.file_name()?.to_str()?.eq_ignore_ascii_case("g++.exe"){return None}let base=exe.parent()?.parent()?;if !base.join("lib/gcc").is_dir(){return None}
    let mut all=Vec::new();files(&base.join("lib/gcc"),true,&mut all)?;
    all.retain(|p|p.extension().and_then(|s|s.to_str())==Some("exe")||p.file_name().is_some_and(|n|n=="specs"));
    for entry in fs::read_dir(exe.parent()?).ok()?{let p=entry.ok()?.path();if p.extension().and_then(|s|s.to_str())==Some("dll")||p==exe||matches!(p.file_name().and_then(|s|s.to_str()),Some("as.exe"|"ld.exe")){all.push(p)}}all.sort();
    let stamps=all.iter().map(|p|{let m=fs::metadata(p).ok()?;Some((p.to_string_lossy().into_owned(),m.len(),m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos()))}).collect::<Option<Vec<_>>>()?;
    
    if cancel.load(Ordering::SeqCst){return None}
    let mut contents=serde_json::to_vec(&stamps).ok()?;contents.extend_from_slice(hash(&read_bounded(exe,64*1024*1024,Some(cancel)).ok()?).as_bytes());
    // Directory names participate in library resolution; receipt files themselves are hashed on every hit.
    for dir in [base.join("lib"),base.join("lib/gcc")]{let mut names=fs::read_dir(dir).ok()?.map(|e|e.ok().map(|e|e.file_name().to_string_lossy().into_owned())).collect::<Option<Vec<_>>>()?;names.sort();contents.extend_from_slice(&serde_json::to_vec(&names).ok()?);}
    let digest=hash(&contents);Some(digest)
}
pub fn lookup(req:&Request,data:&Path,work:&Path,source:&Path,cancel:&AtomicBool)->(Option<Candidate>,bool,String){
    let attempt=(||->Option<(Candidate,bool,String)>{
        if !ordinary(&req.tool.arguments)||cancel.load(Ordering::SeqCst)||["COMPILER_PATH","GCC_EXEC_PREFIX","LIBRARY_PATH"].iter().any(|k|std::env::var(k).is_ok_and(|v|!v.is_empty()))||req.tool.arguments.iter().any(|a|["__DATE__","__TIME__","__TIMESTAMP__"].iter().any(|m|a.contains(m))){return None}
        let began=Instant::now();let identity=toolchain(Path::new(&req.tool.executable),cancel)?;
        let name=source.file_name()?.to_str()?;let mut args=req.tool.arguments.clone();args.extend(["-M".into(),"-MF".into(),"cache-deps.txt".into(),"-MT".into(),"ide-cache".into(),name.into()]);
        let left=req.limits.compile_ms.saturating_sub(began.elapsed().as_millis() as u64);if left==0{return None}
        let result=runner::process(&req.tool.executable,&args,work,&[],left,65536,cancel,&|_|{}).ok()?;
        if result.exit!=Some(0)||result.reason.is_some()||!result.cleaned{return None}
        let dep=String::from_utf8(read_bounded(&work.join("cache-deps.txt"),4*1024*1024,Some(cancel)).ok()?).ok()?;let paths=dependency_words(&dep)?;if paths.len()>10000{return None}
        let mut dependencies=BTreeMap::new();for p in paths{let p=PathBuf::from(p);let p=if p.is_absolute(){p}else{work.join(p)};let full=fs::canonicalize(&p).ok()?;let bytes=read_bounded(&full,32*1024*1024,Some(cancel)).ok()?;
            if bytes.len()>32*1024*1024||[b"__DATE__".as_slice(),b"__TIME__",b"__TIMESTAMP__"].iter().any(|m|bytes.windows(m.len()).any(|w|w==*m)){return None}
            if p.with_file_name(format!("{}.gch",p.file_name()?.to_str()?)).exists(){return None}
            if full!=fs::canonicalize(source).ok()? {dependencies.insert(full.to_string_lossy().into_owned(),hash(&bytes));}
        }
        let env=["CPATH","CPLUS_INCLUDE_PATH","C_INCLUDE_PATH","LIBRARY_PATH","GCC_EXEC_PREFIX","COMPILER_PATH","SOURCE_DATE_EPOCH"].map(|k|(k,std::env::var(k).unwrap_or_default()));
        let key=hash(&serde_json::to_vec(&("sport-ide/compile-cache/v2",&req.source_path.rsplit(['\\','/']).next(),&req.tool.executable,&req.tool.arguments,hash(&read_bounded(source,32*1024*1024,Some(cancel)).ok()?),identity,env)).ok()?);
        let root=data.join("compile-cache");fs::create_dir_all(&root).ok()?;if fs::symlink_metadata(&root).ok()?.file_type().is_symlink(){return None}
        let candidate=Candidate{root:root.clone(),key:key.clone(),dependencies};
        let receipt_path=root.join(format!("{key}.json"));let binary=root.join(format!("{key}.exe"));
        if fs::metadata(&receipt_path).ok().is_some_and(|m|m.len()<4*1024*1024){if let Ok(bytes)=read_bounded(&receipt_path,4*1024*1024,Some(cancel)){if let Ok(r)=serde_json::from_slice::<Receipt>(&bytes){if r.format=="sport-ide/compile-cache/v2"&&r.dependencies==candidate.dependencies&&!r.link.is_empty()&&r.link.iter().all(|(p,sha)|read_bounded(Path::new(p),64*1024*1024,Some(cancel)).ok().is_some_and(|b|hash(&b)==*sha)){if let Ok(bytes)=read_bounded(&binary,64*1024*1024,Some(cancel)){if bytes.len()<=64*1024*1024&&hash(&bytes)==r.binary{storage::atomic_write(&work.join("solution.exe"),&bytes).ok()?;return Some((candidate,true,r.log))}}}}}}
        Some((candidate,false,String::new()))
    })();attempt.map(|(c,hit,log)|(Some(c),hit,log)).unwrap_or((None,false,String::new()))
}
pub fn store(c:Candidate,work:&Path,log:String,cancel:&AtomicBool){
    if cancel.load(Ordering::SeqCst){return}let Ok(bytes)=read_bounded(&work.join("solution.exe"),64*1024*1024,Some(cancel))else{return};if bytes.len()>64*1024*1024{return}
    // Files changed during compilation invalidate publication, even when the compilation succeeded.
    if c.dependencies.iter().any(|(p,sha)|read_bounded(Path::new(p),64*1024*1024,Some(cancel)).ok().is_none_or(|b|hash(&b)!=*sha)){return}
    let mut link=BTreeMap::new();for line in log.lines(){let p=Path::new(line.trim());if p.is_absolute()&&p.is_file()&&matches!(p.extension().and_then(|s|s.to_str()),Some("a"|"o"|"dll")){let Ok(bytes)=read_bounded(Path::new(p),64*1024*1024,Some(cancel))else{return};link.insert(p.to_string_lossy().into_owned(),hash(&bytes));}}
    if link.is_empty(){return}
    let r=Receipt{link,format:"sport-ide/compile-cache/v2".into(),dependencies:c.dependencies,binary:hash(&bytes),log};
    if storage::atomic_write(&c.root.join(format!("{}.exe",c.key)),&bytes).is_err(){return}let _=storage::atomic_write(&c.root.join(format!("{}.json",c.key)),&serde_json::to_vec(&r).unwrap_or_default());
    let mut receipts=Vec::new();if let Ok(entries)=fs::read_dir(&c.root){for e in entries.flatten(){let name=e.file_name().to_string_lossy().into_owned();if name.len()==69&&name.ends_with(".json")&&name[..64].bytes().all(|b|b.is_ascii_hexdigit())&&e.file_type().ok().is_some_and(|t|t.is_file()){if let Ok(m)=e.metadata(){receipts.push((e.path(),m.modified().ok(),m.len()+fs::metadata(e.path().with_extension("exe")).map(|m|m.len()).unwrap_or(0)))}}}}
    receipts.sort_by_key(|e|e.1);let mut total:u64=receipts.iter().map(|e|e.2).sum();let mut count=receipts.len();for (p,_,size) in receipts{if count<=32&&total<=256*1024*1024{break}if p.file_stem().and_then(|v|v.to_str())==Some(&c.key){continue}let _=fs::remove_file(p.with_extension("exe"));let _=fs::remove_file(p);total=total.saturating_sub(size);count-=1}
}
#[cfg(test)]mod tests{use super::*;#[test]fn dependency_spaces_and_windows_paths(){assert_eq!(dependency_words("ide-cache: source-cpp.cpp C:/path\\ with\\ space/x.h \\\n C:/more.h\n").unwrap(),vec!["source-cpp.cpp","C:/path with space/x.h","C:/more.h"])}#[test]fn exotic_compiler_arguments_bypass(){assert!(ordinary(&["-std=c++20".into(),"-O2".into(),"-Wall".into()]));for flag in ["@flags","-fplugin=evil","-c","-M","-lfoo","-Wl,-Tscript"]{assert!(!ordinary(&[flag.into()]));}}}
