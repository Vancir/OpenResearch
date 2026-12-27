import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
function inject(file,needle,value){
 const source=readFileSync(file,'utf8')
 assert.equal(source.split(needle).length,2,needle)
 writeFileSync(file,source.replace(needle,()=>value))
}
const dt='std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis()'
const chunk='if let Some(text) = update["content"]["text"].as_str() {'
inject('crates/agents-acp/src/driver/events.rs',chunk,chunk+`
                    if let Some(token) = text.strip_prefix("Witness ").and_then(|s| s.get(..4)) {
                        eprintln!("FRAME applied Witness {} {}", token, ${dt});
                    }`)
function record(stage){
 return `if message.role == "assistant" {
        if let Some(text) = message.parts.first().and_then(|p| p.text.as_deref()).filter(|s| s.starts_with("Witness ")) {
            eprintln!("FRAME ${stage} {} {} {}", message.id, text.len(), ${dt});
        }
    }`
}
const emit='            self.emit(event);'
inject('crates/turns/src/db/turns.rs',emit,`            if let TurnEvent::ChatMessage { message, .. } = &event {
                ${record('persisted')}
            }
${emit}`)
const start='    let prior = recent'
inject('crates/orx/src/commands/up/event_socket.rs',start,`    ${record('socket')}
${start}`)
inject('e2e/src/orx.ts',"realpathSync(mkdtempSync('/tmp/orx-e2e-'))",'realpathSync(process.env.ORX_BENCH_ROOT!)')
const acp='crates/agents-acp/src/'
function stamp(stage,text){
 return `if let Some(token) = ${text}.and_then(|s| s.strip_prefix("Witness ")).and_then(|s| s.get(..4)) {
     eprintln!("FRAME ${stage} Witness {} {}", token, ${dt});
 }`
}
const receive='let _ = sender.send((offset, bytes.to_vec())).await;'
inject('crates/keep/src/lib.rs',receive,`${stamp('kept','std::str::from_utf8(bytes).ok().and_then(|s| s.find("Witness ").map(|i| &s[i..]))')}
                    ${receive}`)
const parse='if let Ok(value) = serde_json::from_str(&line) {'
inject(acp+'process/wire.rs',parse,`${stamp('line','line.find("Witness ").map(|i| &line[i..])')}
        ${parse}
            ${stamp('parsed','(&value as &serde_json::Value)["params"]["update"]["content"]["text"].as_str()')}`)
const notification='let update = &notification.params["update"];'
inject(acp+'process/launch.rs',notification,notification+'\n'+stamp('notified','update["content"]["text"].as_str()'))
function event(stage){
 return `if let Event::Update(frame) = &event {
   ${stamp(stage,'frame["content"]["text"].as_str()')}
 }`
}
const channel='return sender.send(event).is_ok();'
inject(acp+'process/session.rs',channel,event('queued')+'\n'+channel)
const driver=acp+'driver.rs'
const mark='ctx.mark_delivery(DeliveryState::Accepted);'
inject(driver,mark,event('dequeued')+'\n'+mark+'\n'+event('accepted'))
const drain='while let Ok(event) = events.try_recv() {'
const src=readFileSync(driver,'utf8')
assert.equal(src.split(drain).length,3)
writeFileSync(driver,src.replaceAll(drain,drain+'\n'+event('drained')))
const spawn='const started = spawn(binary, args, { env, stdio:'
inject('e2e/src/orx.ts',spawn,'const started = spawn(binary, args, { env: {...env, ORX_BENCH_WATCH: process.env.ORX_BENCH_WATCH}, stdio:')
const reset='if resume.is_none() {\n        watchdog.reset();'
inject(driver,reset,`let arm = std::env::var("ORX_BENCH_WATCH").unwrap();
    assert!(matches!(arm.as_str(),"async"|"active"|"both"));
    eprintln!("FRAME arm {} {} {}", ctx.input.session_id, arm, ${dt});
    ${reset}`)
const active='let active = std::mem::take(&mut received_event);'
inject(driver,active,active+`
                    eprintln!("FRAME tick {} {} {}", ctx.input.session_id, ${dt}, active);
                    let active = active && arm != "async";`)
const host=acp+'process/host.rs'
const begin='self.prune_slots();\n        let slots: Vec<_>'
inject(host,begin,`let start = ${dt};
        let mut examined = 0;
        let mut checks = 0;
        let filter = std::env::var("ORX_BENCH_WATCH").unwrap() == "both";
        ${begin}`)
const age='if (policy.max_idle.is_some() || age >= policy.idle_timeout)\n                            && !client.running_a_command()'
inject(host,age,`examined += 1;
                        if (!filter || policy.max_idle.is_some() || age >= policy.idle_timeout)
                            && { checks += 1; !client.running_a_command() }`)
const picked='let picked = agents_shared::lifecycle::pick_idle('
inject(host,picked,`eprintln!("FRAME reap {} {} {} {}", start, ${dt}, examined, checks);
        ${picked}`)
inject(driver,'inspect_command(client: &Arc<Client>)','inspect_command(client: &Arc<Client>, id: String, requested: u128)')
inject(driver,'checks.push(inspect_command(client));',`checks.push(inspect_command(client, ctx.input.session_id.clone(), ${dt}));`)
const permit='let _permit = permit;'
inject(driver,permit+'\n        client.running_a_command()',permit+`
        let start = ${dt};
        let busy = client.running_a_command();
        eprintln!("FRAME scan {} {} {} {}", id, requested, start, ${dt});
        busy`)
