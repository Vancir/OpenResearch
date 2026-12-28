export const counts = [2,64,256]
export function schedule() {
  const rows = []
  for(let block=0;block<6;block++){
    const i=Math.floor(block/2)
    const order=counts.slice(i).concat(counts.slice(0,i))
    if(block%2)order.reverse()
    for(const count of order) {
      const arms=(block+counts.indexOf(count))%2 ? ['grouped','base'] : ['base','grouped']
      for(const label of arms)rows.push({block,count,label})
    }
  }
  return rows
}

export function fixture(count) {
  const reports=Array.from({length:count},(_,i)=>({
    writeReport:'artifacts/r'+i+'.md',content:'# Report '+i+'\nOriginal text',
  }))
  reports.push({writeReport:reports[0].writeReport,content:'# Revised 0\nA\nB\n'})
  return {reports,prompt:'Build '+count+' reports.',answer:'Finished '+count+' reports.'}
}
