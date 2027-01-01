import type { Profile } from "./schema.ts";

const WEIGHTS = {
  name_exact: 10,
  role: 6,
  expertise_keywords: 3,
  when_to_use: 2,
  core_mission: 1,
} as const;

export interface SearchResult {
  name: string;
  role: string;
  score: number;
  when_to_use?: string;
}

export interface SearchResponse {
  results: SearchResult[];
  message?: string;
  names?: string[];
}

function splitQuery(query: string): string[] {
  return query.toLowerCase().split(/[\s.,;:!?]+/).filter((term) => term.length > 0);
}

function scoreProfile(profile: Profile, queryTerms: string[]): number {
  let score = 0;
  const nameLower = profile.name.toLowerCase();
  const roleLower = profile.role.toLowerCase();
  const keywordsLower = profile.expertise_keywords?.map((kw) => kw.toLowerCase()) ?? [];
  const whenToUseLower = profile.when_to_use?.toLowerCase() ?? "";
  const coreMissionLower = profile.core_mission.toLowerCase();

  for (const term of queryTerms) {
    if (nameLower === term) {
      score += WEIGHTS.name_exact;
    }
    if (roleLower.includes(term)) {
      score += WEIGHTS.role;
    }
    for (const keyword of keywordsLower) {
      if (keyword.includes(term)) {
        score += WEIGHTS.expertise_keywords;
        break;
      }
    }
    if (whenToUseLower.includes(term)) {
      score += WEIGHTS.when_to_use;
    }
    if (coreMissionLower.includes(term)) {
      score += WEIGHTS.core_mission;
    }
  }

  return score;
}

export function searchProfiles(profiles: Profile[], query: string, limit: number = 5): SearchResponse {
  const queryTerms = splitQuery(query);
  const allNames = profiles.map((p) => p.name).sort();

  if (queryTerms.length === 0) {
    return {
      results: [],
      message: "empty query",
      names: allNames,
    };
  }

  const scored = profiles.map((profile) => ({
    name: profile.name,
    role: profile.role,
    score: scoreProfile(profile, queryTerms),
    when_to_use: profile.when_to_use,
  }));

  const withScores = scored.filter((s) => s.score > 0);

  if (withScores.length === 0) {
    return {
      results: [],
      message: "no profiles matched",
      names: allNames,
    };
  }

  withScores.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.name.localeCompare(b.name);
  });

  return {
    results: withScores.slice(0, limit),
  };
}