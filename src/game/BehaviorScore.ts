import * as THREE from 'three';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ensureGameSession } from '../net/GameBackend';

export interface BehaviorMetrics {
  cleanDrivingScore: number;
  teamworkScore: number;
  sportsmanshipScore: number;
}

export interface MeritPayoutSummary {
  earned: number;
  balance: number;
  dailyEarned: number;
  dailyCap: number;
  metrics: BehaviorMetrics;
}

const DAILY_SOFT_CAP = 300;
const LOCAL_DAILY_KEY = 'mi_merit_daily';
const LOCAL_BALANCE_KEY = 'mi_merit_coins';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function localDay(): string {
  return new Date().toISOString().slice(0, 10);
}

export class BehaviorScore {
  private readonly previousPosition = new THREE.Vector3();
  private hasPreviousPosition = false;
  private collisionActive = false;
  private cleanDrivingScore = 0;
  private teamworkScore = 0;
  private sportsmanshipScore = 0;
  private matchId = crypto.randomUUID();

  constructor(private readonly client: SupabaseClient | null) {}

  public startMatch(): void {
    this.cleanDrivingScore = 0;
    this.teamworkScore = 0;
    this.sportsmanshipScore = 0;
    this.hasPreviousPosition = false;
    this.collisionActive = false;
    this.matchId = crypto.randomUUID();
  }

  public recordDrivingSample(position: THREE.Vector3 | null, crashImpulse = 0): void {
    if (!position) {
      this.hasPreviousPosition = false;
      this.collisionActive = false;
      return;
    }

    if (this.hasPreviousPosition) {
      const distance = this.previousPosition.distanceTo(position);
      if (distance > 0 && distance < 8 && crashImpulse < 3) {
        this.cleanDrivingScore = Math.min(1000, this.cleanDrivingScore + distance * 0.12);
      }
    }
    if (crashImpulse >= 3 && !this.collisionActive) {
      this.cleanDrivingScore = Math.max(0, this.cleanDrivingScore - 12);
    }
    this.collisionActive = crashImpulse >= 3;
    this.previousPosition.copy(position);
    this.hasPreviousPosition = true;
  }

  public recordTeamwork(points = 1): void {
    if (Number.isFinite(points) && points > 0) {
      this.teamworkScore = Math.min(100, this.teamworkScore + points);
    }
  }

  public recordSportsmanship(points = 1): void {
    if (Number.isFinite(points) && points > 0) {
      this.sportsmanshipScore = Math.min(100, this.sportsmanshipScore + points);
    }
  }

  public async completeMatch(displayName: string): Promise<MeritPayoutSummary> {
    const metrics = this.snapshot();
    let summary: MeritPayoutSummary;
    if (this.client) {
      await ensureGameSession(this.client);
      const { data, error } = await this.client.rpc('payout_match_merit', {
        p_match_id: this.matchId,
        p_display_name: displayName.slice(0, 24),
        p_clean_driving_score: metrics.cleanDrivingScore,
        p_teamwork_score: metrics.teamworkScore,
        p_sportsmanship_score: metrics.sportsmanshipScore,
      });
      if (error) throw error;
      if (!isRecord(data)) throw new Error('Merit payout returned an invalid response.');
      const returnedMetrics = isRecord(data.metrics) ? data.metrics : {};
      summary = {
        earned: readNumber(data.earned, 0),
        balance: readNumber(data.balance, 0),
        dailyEarned: readNumber(data.dailyEarned, 0),
        dailyCap: readNumber(data.dailyCap, DAILY_SOFT_CAP),
        metrics: {
          cleanDrivingScore: readNumber(returnedMetrics.cleanDrivingScore, metrics.cleanDrivingScore),
          teamworkScore: readNumber(returnedMetrics.teamworkScore, metrics.teamworkScore),
          sportsmanshipScore: readNumber(returnedMetrics.sportsmanshipScore, metrics.sportsmanshipScore),
        },
      };
    } else {
      summary = this.completeMatchLocally(metrics);
    }
    this.startMatch();
    return summary;
  }

  private snapshot(): BehaviorMetrics {
    return {
      cleanDrivingScore: Math.round(this.cleanDrivingScore),
      teamworkScore: Math.round(this.teamworkScore),
      sportsmanshipScore: Math.round(this.sportsmanshipScore),
    };
  }

  private completeMatchLocally(metrics: BehaviorMetrics): MeritPayoutSummary {
    const requested =
      Math.floor(Math.min(1000, metrics.cleanDrivingScore) / 100) +
      Math.floor(Math.min(100, metrics.teamworkScore) * 5) +
      Math.floor(Math.min(100, metrics.sportsmanshipScore) * 5);
    let dailyEarned = 0;
    try {
      const stored = JSON.parse(localStorage.getItem(LOCAL_DAILY_KEY) ?? 'null') as
        | { day?: string; earned?: number }
        | null;
      if (stored?.day === localDay() && Number.isFinite(stored.earned)) {
        dailyEarned = Math.max(0, Math.min(DAILY_SOFT_CAP, stored.earned!));
      }
    } catch {
      dailyEarned = 0;
    }
    const earned = Math.min(requested, DAILY_SOFT_CAP - dailyEarned);
    dailyEarned += earned;
    const storedBalance = Number(localStorage.getItem(LOCAL_BALANCE_KEY) ?? 0);
    const balance = (Number.isFinite(storedBalance) ? Math.max(0, storedBalance) : 0) + earned;
    localStorage.setItem(LOCAL_DAILY_KEY, JSON.stringify({ day: localDay(), earned: dailyEarned }));
    localStorage.setItem(LOCAL_BALANCE_KEY, String(balance));
    return { earned, balance, dailyEarned, dailyCap: DAILY_SOFT_CAP, metrics };
  }
}
