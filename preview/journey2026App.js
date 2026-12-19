import express from 'express'
import { createProfilePrivacySession } from '../src/controllers/profilePrivacyController.js'
import { journeyRouter } from '../src/routes/journey2026Routes.js'
import { PROFILE_PRIVACY_SESSION_ACTION } from '../src/services/profilePrivacyService.js'

// No application startup, worker, chain calls or access to the production member database.
export function createJourneyPreviewApp() {
  if (process.env.JOURNEY_2026_FOUNDER_REVIEW !== 'true' || process.env.JOURNEY_2026_ENABLED !== 'true'
      || PROFILE_PRIVACY_SESSION_ACTION !== 'journey_2026_founder_preview_read_only') throw Error('Preview configuration required')
  const app = express()
  app.disable('x-powered-by')
  app.use((req,res,next) => {
    res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow'})
    next()
  })
  app.post('/api/profile-privacy/session', express.json({limit:'4kb'}), createProfilePrivacySession)
  app.use('/api/journey/2026', journeyRouter())
  app.use((req,res) => res.sendStatus(404))
  app.use((err,req,res,next) => res.status([400,401,403,413].includes(err.status) ? err.status : 503)
    .json({ok:false,message:'Preview request could not be completed'}))
  return app
}
