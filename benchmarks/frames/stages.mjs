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
