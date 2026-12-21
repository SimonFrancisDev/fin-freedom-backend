// A fixed edition. Changing the cutoff requires a new evidence set and edition id.
export const edition = Object.freeze({
  id: 'ffn-2026-137-99230984-v1', chainId: 137, block: 99230984,
  hash: '0x6a0c4474682c3e394158d2ba7f7c6ebee244f5792c0a3b11ee76e95af57fc6e9',
  endExclusive: '2026-12-18T00:00:00.000Z',
})
export const countKeys = ['ffLevels','plusLevels','p4','p12','p39','ffAuto','ffRecycles']
// decimals() on the three Polygon token contracts at the edition block.
export const assetDecimals = Object.freeze({USDT:6,FGT:6,FGTr:6})
export const assets = Object.keys(assetDecimals)
const walletPattern = /^0x[0-9a-f]{40}$/
const hashPattern = /^0x[0-9a-f]{64}$/
export function snapshotKey(wallet) {
  if (!walletPattern.test(wallet)) throw new Error('Invalid snapshot subject')
  return edition.id + ':' + wallet
}
function vetted(field, validate) {
  if (field == null) return null
  if (field.status !== 'verified' || !hashPattern.test(field.evidenceDigest ?? '') || !validate(field.value))
    throw new Error('Invalid reviewed metric')
  return field.value
}
function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false
  const t=Date.parse(value+'T00:00:00.000Z')
  return Number.isFinite(t) && new Date(t).toISOString().slice(0,10)===value && t<Date.parse(edition.endExclusive)
}
export function privateView(wallet, row) {
  const key=snapshotKey(wallet), base={edition,subject:wallet,state:'unavailable'}
  if (!row || row.status!=='reviewed') return base
  if (row._id!==key || row.wallet!==wallet || row.editionId!==edition.id ||
      row.blockHash!==edition.hash || row.chainId!==137 || !hashPattern.test(row.identityEvidenceDigest??''))
    throw new Error('Snapshot binding mismatch')
  if (row.state==='guest' || row.state==='late') return {...base,state:row.state}
  if (row.state!=='member') throw new Error('Invalid snapshot state')
  const metrics=row.metrics??{}
  const joined=vetted(metrics.joined,dateOnly)
  const days=joined==null?null:(Date.parse(edition.endExclusive)-Math.max(Date.parse(joined+'T00:00:00Z'),Date.UTC(2026,0,1)))/86400000
  const counts=Object.fromEntries(countKeys.map(k=>[k,vetted(metrics[k],v=>Number.isSafeInteger(v)&&v>=0)]))
  const rewards=Object.fromEntries(assets.map(k=>{
    const v=vetted(metrics[k],a=>a&&typeof a.raw==='string'&&/^(0|[1-9]\d{0,77})$/.test(a.raw)&&
      a.decimals===assetDecimals[k])
    return [k,v===null?null:{raw:v.raw,decimals:v.decimals}]
  }))
  return {...base,state:'member',joined,days,counts,rewards}
}
