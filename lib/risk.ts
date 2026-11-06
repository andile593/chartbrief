import rules from "./rules.json";

export type RiskInput = {
  instrument: keyof typeof rules.instruments;
  direction: "long" | "short";
  entry: number;
  stop: number;
  targets: number[];
  lots: number;      // YOUR chosen lot size
  balance: number;   // account balance in ZAR
  usdZar: number;    // Rand per 1 USD
};

export function sizeTrade(i: RiskInput) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const spec = rules.instruments[i.instrument];

  if (!(i.usdZar > 0)) errors.push("Enter a valid USD/ZAR rate.");
  if (!(i.lots >= 0.01)) errors.push("Lot size must be at least 0.01.");
  else if (Math.abs(i.lots * 100 - Math.round(i.lots * 100)) > 1e-6)
    errors.push("Lot size must be in steps of 0.01.");

  const stopOk = i.direction === "long" ? i.stop < i.entry : i.stop > i.entry;
  if (!stopOk) errors.push("Stop is on the wrong side of entry.");
  const stopDist = Math.abs(i.entry - i.stop);
  if (stopDist === 0) errors.push("Stop distance is zero.");
  const targetsOk = i.targets.every(t => (i.direction === "long" ? t > i.entry : t < i.entry));
  if (!targetsOk) errors.push("A target is on the wrong side of entry.");
  if (errors.length) return { valid: false as const, errors };

  // Rand value of a 1.0 point move at your lot size
  const perPointZAR = i.lots * spec.valuePerPointPerLot * i.usdZar;
  const riskZAR = stopDist * perPointZAR;
  const riskPct = (riskZAR / i.balance) * 100;

  if (riskZAR >= i.balance)
    warnings.push(`If the stop hits you lose R${round(riskZAR)}, which is MORE than your balance of R${round(i.balance)}. Do not take this trade.`);
  else if (riskPct > 10)
    warnings.push(`Very high risk: ${round(riskPct)}% of your balance on one trade.`);
  else if (riskPct > 3)
    warnings.push(`High risk: ${round(riskPct)}% of your balance on one trade.`);

  const rewards = i.targets.map(t => {
    const dist = Math.abs(t - i.entry);
    return { target: t, profitZAR: round(dist * perPointZAR), rr: round(dist / stopDist) };
  });

  return {
    valid: true as const,
    lots: i.lots,
    stopDistance: round(stopDist),
    riskAmount: round(riskZAR),
    riskPct: round(riskPct),
    rewardToRisk: rewards.map(r => r.rr),
    rewards,
    warnings,
    errors,
  };
}

const round = (n: number) => Math.round(n * 100) / 100;