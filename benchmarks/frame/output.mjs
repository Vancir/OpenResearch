import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

export function writeCounters(pid) {
 const raw=readFileSync('/proc/'+pid+'/io','utf8')
 const pairs=Object.fromEntries(raw.trim().split('\n').map(line=>line.split(': ')))
 const values={writeBytes:Number(pairs.write_bytes),writeCalls:Number(pairs.syscw),writeChars:Number(pairs.wchar)}
 for(const v of Object.values(values))assert(Number.isSafeInteger(v)&&v>=0,'invalid process IO')
 return values
}

export function outputTimes(log,index,n,before,after,stable) {
 const key='OUTPUT '+String(index).padStart(3,'0')+' '
 const lines=readFileSync(log,'utf8').split('\n').filter(line=>line.startsWith(key))
 assert.equal(lines.length,1,'expected one agent timing record')
 const [,,chunks,first,last]=lines[0].split(' ')
 assert.equal(Number(chunks),n)
 const firstNs=BigInt(first)
 const lastNs=BigInt(last)
 assert(before<=after && after<=firstNs && firstNs<=lastNs && lastNs<=process.hrtime.bigint())
 const metrics={firstQueued:Number(firstNs-after)/1e6,lastQueued:Number(lastNs-after)/1e6,
  outputSpan:Number(lastNs-firstNs)/1e6}
 if(stable!=null) {
  metrics.afterOutputUpper=stable-metrics.lastQueued
  metrics.afterOutputLower=stable-Number(lastNs-before)/1e6
 }
 return metrics
}
