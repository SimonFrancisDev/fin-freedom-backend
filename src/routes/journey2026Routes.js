import express from 'express';
import env from '../config/env.js';
import { requireWalletSession } from '../middleware/requireWalletSession.js';
import { fetchCommunityLeaderboard } from '../services/read/communityAnalyticsService.js';
import { festiveMode, canSeeJourney } from '../services/journeyAccess.js';
import { privateView } from '../services/journey2026.js';
import { journeyReader } from '../services/journeyReader.js';

export function journeyRouter({
  settings = process.env,
  leaderboard = fetchCommunityLeaderboard,
  read = journeyReader(settings.JOURNEY_2026_REVIEW_READ_URI),
} = {}) {
  const router = express.Router();
  // Private reads use FFN's existing requireWalletSession middleware below.
  const mode = () => env.CHAIN_ID === 137 && env.NODE_ENV !== 'staging' && read
    ? festiveMode(settings) : 'off';
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Authorization');
    next();
  });
  // Only a hint for public decorations. Never authorize private reads from this value.
  router.post('/visibility', async (req, res) => {
    try {
      const visible = await canSeeJourney(mode(), req.body?.wallet, leaderboard);
      return res.json({ visible });
    } catch { return res.json({ visible: false }); }
  });
  router.get('/me', (req, res, next) => mode() === 'off' ? res.sendStatus(404) : next(),
    requireWalletSession, async (req, res) => {
      if (Object.keys(req.query).length || req.headers['x-profile-viewer-address']) return res.sendStatus(400);
      const wallet = req.walletSession.walletAddress.toLowerCase();
      try {
        if (!await canSeeJourney(mode(), wallet, leaderboard)) return res.sendStatus(403);
        const data = privateView(wallet, await read(wallet));
        if (!await canSeeJourney(mode(), wallet, leaderboard)) return res.sendStatus(403);
        return res.json({ ok: true, data });
      } catch { return res.status(503).json({ ok: false, message: 'Recap temporarily unavailable' }); }
    });
  return router;
}
