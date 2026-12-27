export function order(j,items){
 const start=j%items.length
 return items.slice(start).concat(items.slice(0,start))
}
export function arms(j){
 return j%2?['next','current']:['current','next']
}
export function durations(stamps,names){
 const result={}
 if(stamps.length!==names.length+1)throw Error('invalid probe length')
 names.forEach((name,i)=>{
  const ms=(stamps[i+1]-stamps[i])/1e6
  if(!Number.isFinite(ms)||ms<0)throw Error('invalid '+name)
  result[name]=ms
 })
 return result
}
