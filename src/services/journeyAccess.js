// The only default is the tester audience. A missing store or invalid switch never opens access.
export function festiveMode(settings) {
  const testers = settings.FESTIVE_FOR_TESTERS ?? 'true';
  const everyone = settings.FESTIVE_FOR_EVERYONE ?? 'false';
  const ended = settings.FESTIVE_SEASON_END ?? 'false';
  if (ended !== 'false') return 'off';
  if (testers === 'true' && everyone === 'false') return 'testers';
  if (testers === 'false' && everyone === 'true') return 'everyone';
  return 'off';
}

export async function canSeeJourney(mode, wallet, leaderboard) {
  if (mode === 'everyone') return true;
  if (mode !== 'testers' || typeof wallet !== 'string' || !/^0x[0-9a-f]{40}$/i.test(wallet)) return false;
  // Use the Community page's exact cache key and ordering, including ties.
  const rows = await leaderboard(50);
  return rows.slice(0, 6).some((r, i) => r.rank === i + 1 && r.address.toLowerCase() === wallet.toLowerCase());
}
