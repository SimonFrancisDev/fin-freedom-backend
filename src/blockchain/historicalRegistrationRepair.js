export const historicalRegistrationRepairAbi = [
  'event HistoricalMatrixParentRepaired(address indexed account,uint8 indexed level,address previousParent,address correctedParent,bytes32 indexed planHash)',
];

export function historicalRegistrationEventFields(parsed) {
  if (parsed.name !== 'HistoricalMatrixParentRepaired') return null;
  const args = parsed.args;
  // A level-specific matrix parent is not the permanent referral sponsor.
  return {
    user: args.account.toLowerCase(),
    referrer: '',
    level: Number(args.level),
    raw: {
      account: args.account.toLowerCase(),
      level: args.level.toString(),
      previousParent: args.previousParent.toLowerCase(),
      correctedParent: args.correctedParent.toLowerCase(),
      planHash: args.planHash,
    },
  };
}
