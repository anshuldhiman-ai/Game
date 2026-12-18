import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { ensureGameSession } from './GameBackend';

interface MeritAuction {
  id: string;
  item_type: 'outfit' | 'weapon_attribute';
  item_key: string;
  title: string;
  item_data: Record<string, unknown>;
  starts_at: string;
  ends_at: string;
  minimum_bid: number;
  bid_increment: number;
  highest_bid: number;
  highest_bidder: string | null;
  status: 'scheduled' | 'live';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class AuctionClient {
  private readonly button: HTMLButtonElement;
  private readonly panel: HTMLElement;
  private readonly list: HTMLElement;
  private readonly inventory: HTMLElement;
  private readonly balanceEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private channel: RealtimeChannel | null = null;
  private readonly expiredRefresh = new Set<string>();
  private countdownTimer = 0;

  constructor(
    private readonly client: SupabaseClient | null,
    private readonly displayName: string,
    private readonly onToast: (message: string) => void,
  ) {
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.textContent = '🪙 Merit Auctions';
    this.button.className = 'pill mic-btn';
    this.button.style.cssText = 'position:fixed;right:12px;bottom:48px;z-index:1200';
    document.body.appendChild(this.button);

    this.panel = document.createElement('section');
    this.panel.hidden = true;
    this.panel.setAttribute('aria-label', 'Merit Coin auctions');
    this.panel.style.cssText =
      'position:fixed;right:12px;bottom:96px;z-index:1201;width:min(380px,calc(100vw - 24px));max-height:70vh;overflow:auto;padding:14px;background:#0f172af2;color:#f8fafc;border:1px solid #475569;border-radius:12px;font:13px system-ui,sans-serif;box-shadow:0 12px 40px #0009';
    this.panel.innerHTML =
      '<h3 style="margin:0 0 8px">Live Merit Auctions</h3><div id="auction-balance">Balance: --</div><div id="auction-status" role="status" style="color:#fde68a;margin:6px 0"></div><strong>Your auction wins</strong><div id="auction-inventory" style="margin:4px 0 8px"></div><div id="auction-list"></div>';
    document.body.appendChild(this.panel);
    this.list = this.panel.querySelector('#auction-list')!;
    this.inventory = this.panel.querySelector('#auction-inventory')!;
    this.balanceEl = this.panel.querySelector('#auction-balance')!;
    this.statusEl = this.panel.querySelector('#auction-status')!;
    this.button.addEventListener('click', () => {
      this.panel.hidden = !this.panel.hidden;
      if (!this.panel.hidden) void this.refresh();
    });

    this.countdownTimer = window.setInterval(() => this.updateCountdowns(), 1000);
  }

  public dispose(): void {
    window.clearInterval(this.countdownTimer);
    if (this.channel && this.client) void this.client.removeChannel(this.channel);
    this.button.remove();
    this.panel.remove();
  }

  private async refresh(): Promise<void> {
    if (!this.client) {
      this.statusEl.textContent = 'Supabase is not configured.';
      return;
    }
    this.statusEl.textContent = 'Loading auctions...';
    try {
      await ensureGameSession(this.client);
      if (!this.channel) {
        this.channel = this.client
          .channel('merit-auctions-live')
          .on('postgres_changes', { event: '*', schema: 'public', table: 'merit_auctions' }, () => {
            if (!this.panel.hidden) void this.refresh();
          })
          .subscribe();
      }
      const { error: settleError } = await this.client.rpc('settle_expired_merit_auctions');
      if (settleError) throw settleError;
      const { data: profile, error: profileError } = await this.client.rpc('ensure_player_profile', {
        p_display_name: this.displayName.slice(0, 24),
      });
      if (profileError) throw profileError;
      const profileRecord = isRecord(profile) ? profile : {};
      this.balanceEl.textContent = `Balance: ${Number(profileRecord.merit_coins ?? 0)} Merit Coins`;
      const { data: inventory, error: inventoryError } = await this.client
        .from('player_inventory')
        .select('item_type,item_key')
        .order('created_at', { ascending: false })
        .limit(10);
      if (inventoryError) throw inventoryError;
      this.inventory.textContent = inventory?.length
        ? inventory.map((item) => `${item.item_key} (${item.item_type === 'outfit' ? 'outfit' : 'weapon attribute'})`).join(' • ')
        : 'No wins yet.';

      const { data, error } = await this.client
        .from('merit_auctions')
        .select('id,item_type,item_key,title,item_data,starts_at,ends_at,minimum_bid,bid_increment,highest_bid,highest_bidder,status')
        .in('status', ['scheduled', 'live'])
        .order('starts_at', { ascending: true })
        .limit(30);
      if (error) throw error;
      this.renderAuctions((data ?? []) as MeritAuction[]);
      this.statusEl.textContent = data?.length ? 'Bids escrow immediately; outbid offers are refunded.' : 'No scheduled auctions.';
    } catch (error) {
      this.statusEl.textContent = 'Could not load auctions. Check your connection and account settings.';
      console.error('[auction] Could not load auctions:', error);
    }
  }

  private renderAuctions(auctions: MeritAuction[]): void {
    this.list.replaceChildren();
    for (const auction of auctions) {
      const card = document.createElement('article');
      card.style.cssText = 'padding:10px 0;border-top:1px solid #334155';
      const title = document.createElement('strong');
      title.textContent = auction.title;
      const type = document.createElement('div');
      type.textContent = auction.item_type === 'outfit' ? 'Rare Indian outfit' : 'Balanced weapon attribute';
      const timer = document.createElement('div');
      timer.dataset.auctionId = auction.id;
      timer.dataset.endsAt = auction.ends_at;
      timer.dataset.startsAt = auction.starts_at;
      const bid = document.createElement('div');
      bid.textContent = `High bid: ${auction.highest_bid || auction.minimum_bid} Merit Coins`;
      const amount = document.createElement('input');
      amount.type = 'number';
      amount.min = String(Math.max(auction.minimum_bid, auction.highest_bid + auction.bid_increment));
      amount.step = String(auction.bid_increment);
      amount.value = amount.min;
      amount.setAttribute('aria-label', `Bid for ${auction.title}`);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Place bid';
      button.addEventListener('click', () => void this.placeBid(auction.id, Number(amount.value)));
      card.append(title, type, timer, bid, amount, button);
      this.list.appendChild(card);
    }
    this.updateCountdowns();
  }

  private updateCountdowns(): void {
    const now = Date.now();
    for (const timer of this.list.querySelectorAll<HTMLElement>('[data-ends-at]')) {
      const end = Date.parse(timer.dataset.endsAt ?? '');
      const start = Date.parse(timer.dataset.startsAt ?? '');
      if (!Number.isFinite(end)) continue;
      const target = Number.isFinite(start) && start > now ? start : end;
      const remaining = Math.max(0, Math.ceil((target - now) / 1000));
      if (remaining === 0) {
        timer.textContent = target === start ? 'Auction is live' : 'Auction ended';
        const auctionId = timer.dataset.auctionId;
        if (
          target !== start &&
          auctionId &&
          !this.expiredRefresh.has(auctionId) &&
          !this.panel.hidden
        ) {
          this.expiredRefresh.add(auctionId);
          void this.refresh();
        }
      } else {
        const mins = Math.floor(remaining / 60);
        const secs = remaining % 60;
        timer.textContent = `${target === start ? 'Starts' : 'Ends'} in ${mins}:${String(secs).padStart(2, '0')}`;
      }
    }
  }

  private async placeBid(auctionId: string, amount: number): Promise<void> {
    if (!this.client || !Number.isSafeInteger(amount) || amount <= 0) {
      this.statusEl.textContent = 'Enter a positive whole-number bid.';
      return;
    }
    try {
      await ensureGameSession(this.client);
      const { error } = await this.client.rpc('place_merit_bid', {
        p_auction_id: auctionId,
        p_bid: amount,
      });
      if (error) throw error;
      this.onToast(`Bid of ${amount} Merit Coins accepted.`);
      await this.refresh();
    } catch (error) {
      this.statusEl.textContent = 'Bid rejected. Check your balance, bid increment, and auction timer.';
      console.error('[auction] Bid failed:', error);
    }
  }
}
