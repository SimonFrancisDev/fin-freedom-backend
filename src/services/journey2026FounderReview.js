import mongoose from 'mongoose'
import {edition,privateView,snapshotKey} from './journey2026.js'

// Server-only input for an isolated founder deployment. Never load the member collection here.
export function createFounderReviewReader(encodedRows) {
  if (typeof encodedRows !== 'string' || Buffer.byteLength(encodedRows) > 48 * 1024) throw Error('Invalid review configuration')
  let rows
  try { rows = JSON.parse(encodedRows) } catch { throw Error('Invalid review configuration') }
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 12) throw Error('Invalid review roster')
  const reviewed = new Map()
  for (const row of rows) {
    const view = privateView(row.wallet, row)
    const key = snapshotKey(row.wallet)
    if (view.state !== 'member' || reviewed.has(key) ||
        ['USDT','FGT','FGTr'].some(asset => view.rewards[asset] == null)) throw Error('Invalid reviewed member')
    reviewed.set(key, row)
  }
  return key => reviewed.get(key) ?? null
}

// A separate, read-only snapshot collection; never fall back to the main application DB.
export function createMemberReviewReader(uri, connect = async value => {
  const client = new mongoose.mongo.MongoClient(value, {maxPoolSize:2,serverSelectionTimeoutMS:3000})
  try { await client.connect();return client.db('ffn_wrap_review').collection('journey2026snapshots') }
  catch { await client.close();throw Error('Review storage unavailable') }
}) {
  let parsed
  try { parsed=new URL(uri) } catch { throw Error('Dedicated review storage required') }
  if(parsed.protocol!=='mongodb+srv:' || parsed.pathname!=='/ffn_wrap_review' || !parsed.username || !parsed.password ||
      parsed.hash || [...parsed.searchParams.keys()].some(k=>!['appName','authSource'].includes(k)))
    throw Error('Dedicated review storage required')
  let connection
  return async key => {
    const wallet=key.slice(edition.id.length+1)
    if(snapshotKey(wallet)!==key)throw Error('Invalid edition or subject')
    connection??=connect(uri).catch(()=>{connection=undefined;throw Error('Review storage unavailable')})
    const row=await (await connection).findOne({_id:key,chainId:137,editionId:edition.id,wallet,status:'reviewed'},{maxTimeMS:2000})
    if(row){
      const view=privateView(wallet,row)
      if(view.state==='member'&&Object.values(view.rewards).some(v=>v===null))throw Error('Incomplete review record')
    }
    return row
  }
}
