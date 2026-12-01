/** Handwritten match-v5 shaped fixtures for tests (no real player data). */

const POSITIONS = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];

export interface RawMatchOpts {
  id: string;
  gameVersion?: string;
  queueId?: number;
  durationSec?: number;
  /** 10 champion ids, participants 1..10 (1–5 blue). */
  champs?: number[];
  /** 10 puuids. */
  puuids?: string[];
  blueWins?: boolean;
  /** Per-participant overrides by index 0..9. */
  overrides?: Record<number, Record<string, unknown>>;
  bans?: { 100?: number[]; 200?: number[] };
}

export function rawMatch(o: RawMatchOpts): any {
  const champs = o.champs ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const puuids = o.puuids ?? champs.map((_, i) => `${o.id}-p${i + 1}`);
  const blueWins = o.blueWins ?? true;
  const dur = o.durationSec ?? 1800;
  const participants = champs.map((championId, i) => {
    const teamId = i < 5 ? 100 : 200;
    return {
      participantId: i + 1,
      puuid: puuids[i],
      riotIdGameName: `Player${i + 1}`,
      teamId,
      championId,
      championName: `Champ${championId}`,
      teamPosition: POSITIONS[i % 5],
      individualPosition: POSITIONS[i % 5],
      win: teamId === 100 ? blueWins : !blueWins,
      kills: 2, deaths: 2, assists: 4, champLevel: 15,
      totalMinionsKilled: 180, neutralMinionsKilled: 20,
      goldEarned: 11000,
      totalDamageDealtToChampions: 15000, totalDamageTaken: 18000,
      damageDealtToObjectives: 5000, damageDealtToTurrets: 2000,
      visionScore: 25, wardsPlaced: 10, wardsKilled: 3, visionWardsBoughtInGame: 2,
      totalTimeSpentDead: 60, timeCCingOthers: 12,
      totalHealsOnTeammates: 100, totalDamageShieldedOnTeammates: 50,
      item0: 3031, item1: 0, item2: 1055, item3: 3006, item4: 0, item5: 3072, item6: 3340,
      summoner1Id: 14, summoner2Id: 4,
      perks: { styles: [{ selections: [{ perk: 8005 }] }] },
      firstBloodKill: false, firstBloodAssist: false,
      turretTakedowns: 1, largestMultiKill: 1,
      totalEnemyJungleMinionsKilled: 4,
      gameEndedInEarlySurrender: false,
      challenges: { soloKills: 1, turretPlatesTaken: 2, laneMinionsFirst10Minutes: 70, jungleCsBefore10Minutes: 8 },
      ...(o.overrides?.[i] ?? {}),
    };
  });
  return {
    metadata: { matchId: o.id, participants: puuids },
    info: {
      gameVersion: o.gameVersion ?? '16.22.1.4321',
      queueId: o.queueId ?? 420,
      gameStartTimestamp: 1_760_000_000_000,
      gameEndTimestamp: 1_760_000_000_000 + dur * 1000,
      gameDuration: dur,
      participants,
      teams: [
        { teamId: 100, win: blueWins, bans: (o.bans?.[100] ?? [11, -1]).map((championId, pickTurn) => ({ championId, pickTurn })),
          objectives: { champion: { kills: 10 }, tower: { kills: 7 }, inhibitor: { kills: 1 }, dragon: { kills: 3 }, baron: { kills: 1 }, riftHerald: { kills: 1 }, horde: { kills: 4 } } },
        { teamId: 200, win: !blueWins, bans: (o.bans?.[200] ?? [12]).map((championId, pickTurn) => ({ championId, pickTurn })),
          objectives: { champion: { kills: 8 }, tower: { kills: 3 }, inhibitor: { kills: 0 }, dragon: { kills: 1 }, baron: { kills: 0 }, riftHerald: { kills: 0 }, horde: { kills: 2 } } },
      ],
    },
  };
}
