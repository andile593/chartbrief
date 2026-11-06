import { DateTime } from "luxon";
// Luxon handles US DST automatically (US clocks changed Nov 1, 2026).
export const toSAST = (isoNY: string) =>
  DateTime.fromISO(isoNY, { zone: "America/New_York" }).setZone("Africa/Johannesburg");
export const nowSAST = () => DateTime.now().setZone("Africa/Johannesburg");
