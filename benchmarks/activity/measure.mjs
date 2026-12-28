import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const binary = name => join(process.env.P4_CACHE, name, 'orx')
process.env.TEST_PARALLEL_INDEX = '32'
process.env.ORX_E2E_BINARY = binary('candidate')
const { startAgentScripts } = await import('../../e2e/src/agent.ts')
const { startOrx } = await import('../../e2e/src/orx.ts')
const { startOutside } = await import('../../e2e/src/outside.ts')
const smoke = process.env.P4_SMOKE === '1'
const sizes = smoke ? [4] : [384]
const levels = smoke ? [1] : [6]
const rounds = smoke ? 2 : 12
const calls = smoke ? 1 : 5
const report = data => console.log('::orx:: ' + JSON.stringify(data))
const agent = await startAgentScripts()
const outside = await startOutside()
const arms = []
const watchdog = setTimeout(() => { throw Error('Activity measurement exceeded 12 minutes') }, 720000)
let verified = 0, launched = 0, validated = 0

async function start(name) {
  const orx = await startOrx({agent, outside, binary:binary(name), env:{ORX_TEST_SPEEDUP:'1'}})
  const arm = {name, orx, projects:[], sessions:[], held:[]}
  arms.push(arm)
  await orx.onboard()
  for (const title of ['control','study']) arm.projects.push((await orx.createProject(title)).id)
  report({phase:'setup',step:arms.length})
}

async function seed(arm) {
  const projectId = arm.projects[arm.sessions.length % 2]
  const {session} = await arm.orx.api('/api/chat/sessions', {projectId})
  assert.equal(session.projectId, projectId)
  arm.sessions.push(session.id)
}

async function hold(arm, busy) {
  while (arm.held.length < busy) {
    const sid = arm.sessions[arm.held.length]
    const token = [arm.name,arm.sessions.length,arm.held.length,'hold'].join('-')
    agent.script(token,[{hold:token},{say:'Recorded.'}])
    console.log('Launching',token)
    let timer
    const deadline = new Promise((_,reject)=>{
      timer = setTimeout(()=>reject(Error('Timed out launching '+token)),45000)
    })
    try {
      await Promise.race([arm.orx.api('/api/chat/sessions/'+sid+'/message',{text:token}),deadline])
      await Promise.race([agent.reached(token),deadline])
      arm.held.push(token)
      console.log('Ready',token)
      report({step:++launched})
    } finally {
      clearTimeout(timer)
    }
  }
}

async function read(arm, busy, draining=false) {
  const start = performance.now()
  const {activity} = await arm.orx.api('/api/projects/activity')
  const ms = performance.now() - start
  for (const [index,id] of arm.projects.entries()) {
    const rows = activity.filter(r => r.projectId===id)
    assert.equal(rows.length,1)
    const row = rows[0]
    assert.equal(row.totalAgents,arm.sessions.length/2)
    if (draining && row.activeAgents>0) return false
    assert.equal(row.activeAgents,Math.floor((busy+1-index)/2))
    assert.equal(row.runningExperiments,0)
    assert.equal(row.totalExperiments,0)
  }
  return ms
}

async function drain(arm) {
  for (const token of arm.held.splice(0)) agent.release(token)
  const limit = performance.now()+30000
  while (await read(arm,0,true)===false) {
    assert(performance.now()<limit,'Activity stayed busy')
    await delay(80)
  }
  for (const id of arm.sessions.slice(0,levels.at(-1))) {
    const {messages} = await arm.orx.api('/api/chat/sessions/'+id+'/history')
    const last = messages.at(-1)
    assert(last.completedAt!=null && last.role==='assistant')
    assert.equal(last.parts.map(p=>p.text??'').join(''),'Recorded.')
    report({step:++validated})
  }
}

async function measure(size,busy,round) {
  const order = (round+1)%2
  const data = [[],[]]
  for (let k=0;k<calls;k++) {
    for (const index of [order,1-order]) data[index].push(await read(arms[index],busy))
  }
  const [oldMs,newMs] = data.map(values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)])
  assert(oldMs>0 && newMs>0)
  console.log('TIMES',JSON.stringify({size,busy,round,order,data}))
  report({row:'activity',m:{size,busy,round,first:order?'batched':'baseline',oldMs,newMs,ratio:oldMs/newMs}})
  verified++
}

try {
  await start('candidate')
  await start('activity')
  for (const size of sizes) {
    const phase='seed'+size
    const count=size-arms[0].sessions.length
    report({phase,step:0,of:count,unit:'session pairs'})
    for (let step=1;step<=count;step++) {
      await Promise.all(arms.map(seed))
      if (step%12===0 || step===count) report({step})
    }
    const total=levels.length*rounds
    let step=0
    for (const busy of levels) {
      for (const arm of arms) await read(arm,0)
      report({phase:'launch',step:0,of:busy*arms.length,unit:'agents'})
      await Promise.all(arms.map(arm=>hold(arm,busy)))
      await delay(250)
      for (let warm=0;warm<3;warm++) for (const arm of arms) await read(arm,busy)
      report({phase:'measure'+size,step:0,of:total,unit:'pairs'})
      for (let round=0;round<rounds;round++) {
        await measure(size,busy,round)
        report({step:++step,m:{verified}})
      }
    }
    report({phase:'eval',step:0,of:launched,unit:'replies'})
    await Promise.all(arms.map(drain))
    assert.equal(validated,launched)
  }
  assert.equal(verified,sizes.length*levels.length*rounds)
  assert.deepEqual(agent.finish(),[])
  console.log('Verified return to idle and stored replies')
} finally {
  clearTimeout(watchdog)
  try {
    await Promise.all(arms.map(arm=>arm.orx.close()))
  } finally {
    await outside.close()
    await agent.close()
  }
}
