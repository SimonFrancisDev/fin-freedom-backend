import express from 'express'
import mongoose from 'mongoose'
import env from '../config/env.js'
import {requireWalletSession} from '../middleware/requireWalletSession.js'
import {privateView,snapshotKey} from '../services/journey2026.js'
import {createFounderReviewReader,createMemberReviewReader} from '../services/journey2026FounderReview.js'

export function journeyRouter({enabled=()=>process.env.JOURNEY_2026_ENABLED==='true' && env.CHAIN_ID===137,
  authenticate=requireWalletSession,
  read}={}) {
  const review = process.env.JOURNEY_2026_FOUNDER_REVIEW === 'true'
  if (process.env.VERCEL_ENV === 'preview' && process.env.JOURNEY_2026_ENABLED === 'true' && !review)
    throw Error('Isolated review records required')
  if (review && (env.CHAIN_ID !== 137 || !(process.env.VERCEL_ENV === 'preview' || process.env.NODE_ENV === 'test' && !process.env.VERCEL_ENV)
      || !env.PROFILE_SESSION_SECRET || env.PROFILE_SESSION_SECRET.length < 32))
    throw Error('Review requires an isolated Polygon preview and dedicated session key')
  const store=process.env.JOURNEY_2026_REVIEW_STORE ?? 'members'
  const fixture=store==='test-fixture' && process.env.NODE_ENV==='test' && !process.env.VERCEL
  if(review && store!=='members' && !fixture)throw Error('Dedicated member review storage required')
  const lookup = review
    ? (fixture ? createFounderReviewReader(process.env.JOURNEY_2026_REVIEW_ROWS)
      : createMemberReviewReader(process.env.JOURNEY_2026_REVIEW_READ_URI))
    : read ?? (key=>mongoose.connection.collection('journey2026snapshots').findOne({_id:key},{maxTimeMS:2000}))
  const router=express.Router()
  router.use((req,res,next)=>{
    res.set('Cache-Control','private, no-store')
    res.vary('Authorization')
    if(!enabled()) return res.sendStatus(404)
    next()
  })
  router.get('/me',authenticate,async(req,res)=>{
    if(Object.keys(req.query).length || req.headers['x-profile-viewer-address'])
      return res.status(400).json({ok:false,message:'This endpoint does not accept a profile selector'})
    try {
      const wallet=req.walletSession.walletAddress.toLowerCase()
      const snapshot=await lookup(snapshotKey(wallet))
      return res.json({ok:true,data:privateView(wallet,snapshot)})
    } catch {
      return res.status(503).json({ok:false,message:'Recap temporarily unavailable'})
    }
  })
  return router
}
