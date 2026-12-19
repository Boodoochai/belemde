//! Local debugger service. The broker, adapter, compiler and inferior share one kill-on-close Job.
use crate::{product, runner::{self, Tool}, storage, workbench::{Gate, Sink}};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, fs::{self, File}, io::{BufRead, BufReader, Read, Write}, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU64, Ordering}, mpsc}, thread::{self, JoinHandle}, time::{Duration, Instant}};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Point { pub line: u32, #[serde(default)] pub condition: String, #[serde(default="yes")] pub enabled: bool }
fn yes()->bool {true}
#[derive(Clone, Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Spec {
    pub id: String, pub language: String, pub source: String, pub input: String, pub tool: Tool,
    #[serde(default)] pub debugger: String, #[serde(default)] pub breakpoints: Vec<Point>,
    #[serde(default)] pub stop_on_entry: bool, pub compile_ms: u64, pub output_bytes: usize,
}
fn points_valid(p:&[Point])->bool { p.len()<=256 && p.iter().all(|p|p.line>0 && p.line<=1_000_001 && p.condition.len()<=1024 && !p.condition.contains('\0')) }
fn validate(s:&Spec)->Result<(),String>{
    if !product::safe_id(&s.id) || !matches!(s.language.as_str(),"cpp"|"python") || s.source.len()>1024*1024 || s.input.len()>1024*1024 || !Path::new(&s.tool.executable).is_absolute() || !Path::new(&s.tool.executable).is_file() || s.tool.executable.contains('\0') || s.tool.arguments.len()>128 || s.tool.arguments.iter().any(|a|a.len()>8192||a.contains('\0')) || !points_valid(&s.breakpoints) || !(1..=600000).contains(&s.compile_ms) || !(1024..=1048576).contains(&s.output_bytes) { return Err("Недопустимые параметры отладки".into()); }
    Ok(())
}
type Pending=HashMap<u64,mpsc::SyncSender<Result<Value,String>>>;
struct Live { state: Mutex<Value>, writer: Mutex<Option<File>>, pending: Mutex<Pending>, serial: AtomicU64, cancel: Arc<AtomicBool>, sink: Sink }
impl Live {
    fn publish(&self, v:Value) { if let Ok(mut s)=self.state.lock(){*s=v.clone();} (self.sink)(json!({"event":"debug-change","data":v})); }
    fn snapshot(&self)->Value {self.state.lock().map(|s|s.clone()).unwrap_or(Value::Null)}
    fn send(&self, action:&str, args:Value)->Result<Value,String>{
        let seq=self.serial.fetch_add(1,Ordering::SeqCst)+1;
        let (tx,rx)=mpsc::sync_channel(1);
        {let mut pending=self.pending.lock().map_err(|_|"Debug pending lock")?; if pending.len()>=32{return Err("Очередь отладчика заполнена".into())} pending.insert(seq,tx);}
        let written=(||{let mut writer=self.writer.lock().map_err(|_|"Debug input lock")?; let w=writer.as_mut().ok_or("Отладчик ещё запускается")?; writeln!(w,"{}",json!({"seq":seq,"action":action,"args":args})).map_err(|e|e.to_string())})();
        if let Err(e)=written {self.pending.lock().ok().map(|mut p|p.remove(&seq));return Err(e)}
        let result=rx.recv_timeout(Duration::from_secs(12)).map_err(|_|"Истекло время ответа отладчика. Можно нажать Stop.".to_string()).and_then(|v|v);
        self.pending.lock().ok().map(|mut p|p.remove(&seq));result
    }
}
pub struct Manager { data:PathBuf, tools:PathBuf, gate:Gate, sink:Sink, live:Mutex<Option<Arc<Live>>>, worker:Mutex<Option<JoinHandle<()>>>, start_lock:Mutex<()> }
impl Manager {
    pub fn new(data:PathBuf,tools:PathBuf,gate:Gate,sink:Sink)->Self{
        // Node's entry-point resolver treats a verbatim drive prefix as part of the path.
        Self{data:product::display_path(&data),tools:product::display_path(&tools),gate,sink,live:Mutex::new(None),worker:Mutex::new(None),start_lock:Mutex::new(())}
    }
    pub fn command(&self,action:&str,spec:Option<Spec>,id:Option<&str>,args:Value)->Result<Value,String>{
        if action=="start" {return self.start(spec.ok_or("Нет программы для отладки")?)}
        let live=self.live.lock().map_err(|_|"Debug lock")?.clone();
        let Some(live)=live else{return if action=="status"{Ok(json!({"active":false}))}else{Err("Нет сессии отладки".into())}};
        let state=live.snapshot();
        if action=="status" {return Ok(state)}
        if id!=state["id"].as_str(){return Err("Сессия отладки уже изменилась".into())}
        if action=="stop" {live.cancel.store(true,Ordering::SeqCst);return Ok(Value::Null)}
        if !state["active"].as_bool().unwrap_or(false){return Err("Сессия завершена".into())}
        if !matches!(action,"continue"|"next"|"stepIn"|"stepOut"|"pause"|"scopes"|"variables"|"evaluate"|"breakpoints"|"thread"){return Err("Неизвестная команда отладчика".into())}
        if serde_json::to_vec(&args).map_err(|e|e.to_string())?.len()>300000{return Err("Слишком большой запрос отладчика".into())}
        if action=="breakpoints" {let p:Vec<Point>=serde_json::from_value(args["breakpoints"].clone()).map_err(|e|e.to_string())?;if !points_valid(&p){return Err("Недопустимые точки останова".into())}}
        let query=matches!(action,"scopes"|"variables"|"evaluate");
        if query && (state["phase"]!="paused" || state["stopId"]!=args["stopId"]){return Err("Остановка уже изменилась".into())}
        let result=live.send(action,args.clone())?;
        let now=live.snapshot();
        if query && (now["phase"]!="paused" || now["stopId"]!=args["stopId"]){return Err("Остановка уже изменилась".into())}
        Ok(result)
    }
    fn start(&self,s:Spec)->Result<Value,String>{
        let _guard=self.start_lock.lock().map_err(|_|"Debug start lock")?;validate(&s)?;
        let node=self.tools.join("node/node.exe");let broker=self.tools.join("debugger/broker.mjs");
        if !node.is_file()||!broker.is_file(){return Err("В поставке нет компонентов отладки. Переустановите belemde.".into())}
        let debugger=if s.language=="cpp"{let p=if s.debugger.is_empty(){Path::new(&s.tool.executable).parent().ok_or("Compiler directory")?.join("gdb.exe")}else{PathBuf::from(&s.debugger)};
            if !p.is_absolute()||!p.is_file()||p.to_string_lossy().contains('\0'){return Err("Для C++ нужен внешний GDB с поддержкой MI. Укажите gdb.exe в настройках (обычно рядом с g++.exe).".into())}p}else{PathBuf::new()};
        let cancel=Arc::new(AtomicBool::new(false));
        {let mut g=self.gate.lock().map_err(|_|"Run gate")?;if g.is_some(){return Err("Дождитесь завершения текущей программы".into())}*g=Some(cancel.clone());}
        let prepared=(||->Result<_,String>{
            if let Some(worker)=self.worker.lock().map_err(|_|"Debug worker")?.take(){worker.join().map_err(|_|"Debug worker panic")?;}
            let root=self.data.join("debug");fs::create_dir_all(&root).map_err(|e|e.to_string())?;
            prune(&root);let dir=root.join(&s.id);fs::create_dir(&dir).map_err(|_|"Этот запуск уже существует")?;
            storage::atomic_write(&dir.join(".sportide-debug"),b"sport-ide/debug/v1")?;
            let source=dir.join(if s.language=="cpp"{"source.cpp"}else{"source.py"});storage::atomic_write(&source,s.source.as_bytes())?;storage::atomic_write(&dir.join("input.txt"),s.input.as_bytes())?;
            let live=Arc::new(Live{state:Mutex::new(json!({"id":s.id,"active":true,"phase":"starting","stopId":0,"frames":[],"threads":[],"breakpoints":[],"pids":[],"stdout":"","stderr":"","reason":"Подготовка отладки"})),writer:Mutex::new(None),pending:Mutex::new(HashMap::new()),serial:AtomicU64::new(1),cancel:cancel.clone(),sink:self.sink.clone()});
            let spec=json!({"id":s.id,"language":s.language,"sourcePath":source,"directory":dir,"input":s.input,"tool":s.tool,"debugger":debugger,"executable":dir.join("debug.exe"),"breakpoints":s.breakpoints,"stopOnEntry":s.stop_on_entry||!s.breakpoints.iter().any(|p|p.enabled),"compileMs":s.compile_ms,"outputBytes":s.output_bytes});
            Ok((dir,live,spec))
        })();
        let (dir,live,spec)=match prepared{Ok(v)=>v,Err(e)=>{*self.gate.lock().map_err(|_|"Run gate")?=None;return Err(e)}};
        *self.live.lock().map_err(|_|"Debug lock")?=Some(live.clone());live.publish(live.snapshot());
        let state=live.snapshot();let gate=self.gate.clone();let runtime=Path::new(&s.tool.executable).parent().map(Path::to_path_buf);
        let worker=thread::spawn(move||run(live,gate,node,broker,dir,spec,runtime));
        *self.worker.lock().map_err(|_|"Debug worker")?=Some(worker);Ok(state)
    }
    pub fn shutdown(&self){if let Ok(live)=self.live.lock(){if let Some(l)=live.as_ref(){l.cancel.store(true,Ordering::SeqCst)}}if let Ok(mut worker)=self.worker.lock(){if let Some(w)=worker.take(){let _=w.join();}}}
}
impl Drop for Manager{fn drop(&mut self){self.shutdown()}}
struct CheckedJob {job:runner::containment::Job, verified:Arc<AtomicBool>}
impl Drop for CheckedJob{fn drop(&mut self){self.job.kill();for _ in 0..100{if self.job.empty(){break}thread::sleep(Duration::from_millis(10));}self.verified.store(self.job.empty(),Ordering::SeqCst);}}
fn run(live:Arc<Live>,gate:Gate,node:PathBuf,broker:PathBuf,dir:PathBuf,spec:Value,runtime:Option<PathBuf>){
    let mut cleaned=true;
    let mut final_state=None;
    let verified=Arc::new(AtomicBool::new(true));
    let outcome=(||->Result<(),String>{
        let job=runner::containment::Job::new()?;verified.store(false,Ordering::SeqCst);let checked=CheckedJob{job,verified:verified.clone()};let job=&checked.job;
        let mut child=job.spawn(&node.to_string_lossy(),&[broker.to_string_lossy().into()],&dir,runtime.as_deref())?;
        let mut writer=child.stdin.take().ok_or("Debug stdin")?;writeln!(writer,"{}",json!({"seq":1,"action":"start","spec":spec})).map_err(|e|e.to_string())?;*live.writer.lock().map_err(|_|"Debug writer")?=Some(writer);
        let stdout=child.stdout.take().ok_or("Debug stdout")?;let stderr=child.stderr.take().ok_or("Debug stderr")?;
        let l=live.clone();let reader=thread::spawn(move||{
            let mut reader=BufReader::new(stdout);loop{let mut bytes=Vec::new();let count=reader.by_ref().take(4*1024*1024+1).read_until(b'\n',&mut bytes);if !matches!(count,Ok(n) if n>0){break}if bytes.len()>4*1024*1024{l.cancel.store(true,Ordering::SeqCst);break}
                let Ok(v)=serde_json::from_slice::<Value>(&bytes)else{l.cancel.store(true,Ordering::SeqCst);break};
                if v["event"]=="state" {let mut state=v["state"].clone();if state["active"]==false {state["active"]=json!(true);state["terminalPhase"]=state["phase"].clone();state["phase"]=json!("stopping");}l.publish(state);}
                if let Some(seq)=v["reply"].as_u64(){if let Some(tx)=l.pending.lock().ok().and_then(|mut p|p.remove(&seq)){let _=tx.send(if let Some(e)=v["error"].as_str(){Err(e.into())}else{Ok(v["result"].clone())});}}
            }
        });
        let errors=thread::spawn(move||{let mut reader=stderr;let mut buffer=[0;4096];let mut tail=Vec::new();while let Ok(n)=reader.read(&mut buffer){if n==0{break}tail.extend_from_slice(&buffer[..n]);if tail.len()>8192{tail.drain(..tail.len()-8192);}}String::from_utf8_lossy(&tail).into_owned()});
        let began=Instant::now();let mut why=None;
        loop{if live.cancel.load(Ordering::SeqCst){why=Some("Остановлено".to_string());break}if began.elapsed()>Duration::from_secs(7200){why=Some("Лимит сессии отладки — 2 часа".into());break}
            match child.try_wait(){Ok(Some(_))=>break,Ok(None)=>{},Err(e)=>{why=Some(e);break}}thread::sleep(Duration::from_millis(20));}
        job.kill();let _=child.wait();
        for _ in 0..100{if job.empty(){break}thread::sleep(Duration::from_millis(10));}cleaned=job.empty();
        let _=reader.join();let logs=errors.join().unwrap_or_default();live.writer.lock().ok().map(|mut w|w.take());
        let mut state=live.snapshot();state["active"]=json!(false);state["cleanupVerified"]=json!(cleaned);state["frames"]=json!([]);state["threads"]=json!([]);
        state["phase"]=state.get("terminalPhase").cloned().unwrap_or(json!(if why.is_some(){"terminated"}else{"error"}));
        if let Some(why)=why{state["reason"]=json!(why)}else if state["terminalPhase"].is_null(){state["reason"]=json!(format!("Отладчик завершился неожиданно. {}",logs.chars().take(2048).collect::<String>()));}
        if !cleaned{state["phase"]=json!("error");state["reason"]=json!("Не подтверждена остановка процессов. Перезапустите IDE.");}
        final_state=Some(state);Ok(())
    })();
    if let Err(e)=outcome{cleaned=verified.load(Ordering::SeqCst);let mut state=live.snapshot();state["active"]=json!(false);state["phase"]=json!("error");state["reason"]=json!(e);state["cleanupVerified"]=json!(cleaned);final_state=Some(state);}
    if let Ok(mut p)=live.pending.lock(){for (_,tx) in p.drain(){let _=tx.send(Err("Сессия отладки завершена".into()));}}
    if cleaned {for name in ["output.txt","error.txt","debug.exe"]{let _=fs::remove_file(dir.join(name));}}
    if cleaned{if let Ok(mut g)=gate.lock(){if g.as_ref().is_some_and(|c|Arc::ptr_eq(c,&live.cancel)){*g=None}}}
    if let Some(state)=final_state{live.publish(state);}
}
fn prune(root:&Path){
    let Ok(canonical)=root.canonicalize()else{return};let Ok(entries)=fs::read_dir(root)else{return};
    let mut owned=entries.flatten().filter_map(|e|{let path=e.path();let meta=fs::symlink_metadata(&path).ok()?;if !meta.is_dir()||meta.file_type().is_symlink()||!product::safe_id(&e.file_name().to_string_lossy())||fs::read(path.join(".sportide-debug")).ok()?.as_slice()!=b"sport-ide/debug/v1"{return None}Some((meta.modified().ok()?,path))}).collect::<Vec<_>>();
    owned.sort_by_key(|v|std::cmp::Reverse(v.0));for (_,path) in owned.into_iter().skip(19){if path.canonicalize().ok().is_some_and(|p|p.parent()==Some(&canonical)){let _=fs::remove_dir_all(path);}}
}

#[cfg(test)]mod tests{use super::*;#[test]fn reject_invalid_breakpoints(){assert!(!points_valid(&[Point{line:0,condition:String::new(),enabled:true}]));assert!(!points_valid(&[Point{line:2,condition:"a\0b".into(),enabled:true}]));assert!(points_valid(&[Point{line:2,condition:"n == 7".into(),enabled:true}]));}}
