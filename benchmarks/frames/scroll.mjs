import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
function inject(file,needle,value){
 const source=readFileSync(file,'utf8')
 assert.equal(source.split(needle).length,2,needle)
 writeFileSync(file,source.replace(needle,()=>value))
}
const transcript='ui/src/components/chat/Transcript.tsx'
const chat='ui/src/components/ChatPanel.tsx'
const landing='programmaticScroll.current = element && Math.abs(landing - element.scrollTop) < 0.5 ? null : landing;'
inject(transcript,landing,`const noMove = element && Math.abs(landing - element.scrollTop) < 0.5;
      const pending = programmaticScroll.current;
      if (!window.tailVariant || !noMove) programmaticScroll.current = noMove ? null : landing;
      window.traceTail?.("target", stickToBottom.current, pending, landing, !!noMove, programmaticScroll.current);`)
const update='if (!programmatic && !resized) stickToBottom.current = distance <= 1 || (nearBottom && !movedUp);'
inject(chat,'const movedUp = el.scrollTop < lastTranscriptTop.current;',`const movedUp = el.scrollTop < lastTranscriptTop.current;
    const previous = stickToBottom.current;
    const pending = programmaticScroll.current;`)
inject(chat,update,update+`
    window.traceTail?.("scroll", previous, stickToBottom.current, pending, el.scrollTop, distance, programmatic, resized, movedUp);`)
const sync='if (stickToBottom.current) scrollToEndRef.current?.();'
inject(chat,sync,`window.traceTail?.("resize", stickToBottom.current);
      `+sync)
