// teams.ts — fixed reference data: the teams, and the name and team of each basketball player.
import { text } from "./texts";

export const TEAMS = [
  { id: "team_fra", name: text("team.fra") },
  { id: "team_aus", name: text("team.aus") },
] as const;
export type TeamId = (typeof TEAMS)[number]["id"];

const PLAYERS: Record<string, { name: string; team: TeamId }> = {
  player_ntilikina: { name: "Ntilikina", team: "team_fra" },
  player_fournier: { name: "Fournier", team: "team_fra" },
  player_batum: { name: "Batum", team: "team_fra" },
  player_mbaye: { name: "M'Baye", team: "team_fra" },
  player_gobert: { name: "Gobert", team: "team_fra" },
  player_decolo: { name: "De Colo", team: "team_fra" },
  player_poirier: { name: "Poirier", team: "team_fra" },
  player_albicy: { name: "Albicy", team: "team_fra" },
  player_labeyrie: { name: "Labeyrie", team: "team_fra" },
  player_toupane: { name: "Toupane", team: "team_fra" },
  player_mills: { name: "Mills", team: "team_aus" },
  player_dellavedova: { name: "Dellavedova", team: "team_aus" },
  player_ingles: { name: "Ingles", team: "team_aus" },
  player_kay: { name: "Kay", team: "team_aus" },
  player_bogut: { name: "Bogut", team: "team_aus" },
  player_baynes: { name: "Baynes", team: "team_aus" },
  player_landale: { name: "Landale", team: "team_aus" },
};

const teamById = (id: string | undefined) => TEAMS.find((team) => team.id === id);

/** The name of an option: a team or a basketball player. */
export const labelOf = (id: string) => teamById(id)?.name ?? PLAYERS[id]?.name ?? id;
/** The team of an option: itself, or the team of the basketball player. */
export const teamOf = (id: string | undefined): TeamId | null => teamById(id)?.id ?? PLAYERS[id ?? ""]?.team ?? null;
