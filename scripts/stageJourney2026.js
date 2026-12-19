// Private newline-delimited reviewer output goes via stdin, never via URLs or Git.
// No database connection in dry-run mode. Apply is append-only; never overwrite a snapshot.
import readline from 'node:readline'
import {isDeepStrictEqual} from 'node:util'
import {edition,privateView,assets,countKeys} from '../src/services/journey2026.js'
let mongoose

async function main() {
  const apply=process.argv.length===3 && process.argv[2]==='--apply'
  if(process.argv.length!==2 && !apply) throw Error('Invalid arguments')
  const staged=[],ids=new Set()
  for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
    if(!line.trim())continue
    if(line.length>32000 || staged.length>=100000)throw Error('Batch limit')
    const row=JSON.parse(line)
    const allowed=['_id','wallet','status','state','metrics','editionId','blockHash','chainId','identityEvidenceDigest']
    if(Object.keys(row).some(k=>!allowed.includes(k))||ids.has(row._id))throw Error('Invalid row')
    if(Object.keys(row.metrics??{}).some(k=>!['joined',...countKeys,...assets].includes(k)))throw Error('Unknown metric')
    for(const [metric,field] of Object.entries(row.metrics??{})){
      if(field===null)continue
      if(Object.keys(field).some(k=>!['status','evidenceDigest','value'].includes(k)))throw Error('Unexpected evidence field')
      if(assets.includes(metric) && Object.keys(field.value??{}).some(k=>!['raw','decimals'].includes(k)))throw Error('Unexpected amount field')
    }
    if(row.state!=='member'&&Object.keys(row.metrics??{}).length)throw Error('Unexpected metrics')
    const view=privateView(row.wallet,row)
    if(view.state==='unavailable')throw Error('Unreviewed row')
    ids.add(row._id);staged.push(row)
  }
  if(!staged.length)throw Error('Empty batch')
  if(apply){
    if(process.env.WRAP_IMPORT_EDITION!==edition.id || process.env.CHAIN_ID!=='137' || !process.env.MONGODB_URI)throw Error('Import not authorized')
    ;({default:mongoose}=await import('mongoose'))
    await mongoose.connect(process.env.MONGODB_URI,{autoIndex:false,serverSelectionTimeoutMS:5000})
    const col=mongoose.connection.collection('journey2026snapshots')
    for(const row of staged){
      try{await col.insertOne(row)}
      catch(e){if(e.code!==11000||!isDeepStrictEqual(await col.findOne({_id:row._id}),row))throw Error('Snapshot conflict')}
    }
  }
  console.log(JSON.stringify({edition:edition.id,reviewed:staged.length,mode:apply?'append':'dry-run'}))
}
try{await main()}catch{console.error('Snapshot batch rejected. No member details logged.');process.exitCode=1}
finally{if(mongoose?.connection.readyState)await mongoose.disconnect()}
