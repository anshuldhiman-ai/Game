import * as THREE from 'three';

interface RadioStation {
  name: string;
  subtitle: string;
  streamUrl: string | null;
}

export interface TeleportSpot {
  label: string;
  x: number;
  y: number;
  z: number;
}

const TELEPORT_SPOTS: TeleportSpot[] = [
  { label: 'India Gate Parking', x: 12, y: 1.5, z: 112 },
  { label: 'Airport 2KM', x: 135, y: 1.5, z: 24 },
  { label: 'Taj Mahal', x: 0, y: 1.5, z: -14 },
  { label: 'City Chowk', x: 0, y: 1.5, z: 48 },
  { label: 'Flyover', x: -96, y: 1.5, z: -76 },
  { label: 'Raj Mandir', x: -50, y: 1.5, z: 18 },
  { label: 'Fuel Pump', x: 52, y: 1.5, z: 22 },
];

// Live streams drawn from the open Radio Browser directory (radio-browser.info),
// a community-run, CORS-friendly index built for third-party players. Only
// HTTPS MP3/AAC icecast endpoints are listed: they play natively in an <audio>
// element, so the game needs no HLS library and no mixed-content workaround.
// Every entry below was verified live. If a station goes dark, the R key cycles
// on, or open the radio panel and paste any stream URL you have the right to use.
const DEFAULT_STATIONS: RadioStation[] = [
  {
    name: 'BOLLYWOOD CLASSICS',
    subtitle: 'LIVE • Hindi Golden Era',
    streamUrl: 'https://stream.zeno.fm/6n6ewddtad0uv',
  },
  {
    name: 'RETRO BOLLYWOOD 90s',
    subtitle: 'LIVE • Nineties Hindi Hits',
    streamUrl: 'https://stream-143.zeno.fm/fdgs82xkzhhvv',
  },
  {
    name: 'HINDI GOLD RADIO',
    subtitle: 'LIVE • Hindi Gold',
    streamUrl: 'https://azuracast.vibesounds.in:8010/radio.mp3',
  },
  {
    name: 'BOLLYWOOD 2010s',
    subtitle: 'LIVE • Modern Bollywood',
    streamUrl: 'https://drive.uber.radio/uber/bollywood2010s/icecast.audio',
  },
  {
    name: 'RADIO HUNGAMA',
    subtitle: 'LIVE • Bollywood Dil Se',
    streamUrl: 'https://stream.zeno.fm/143d7gty24zuv',
  },
  {
    name: 'MOHAMMED RAFI RADIO',
    subtitle: 'LIVE • Rafi Classics',
    streamUrl: 'https://stream.zeno.fm/6yqvumgfxtzuv',
  },
  {
    name: 'KISHORE KUMAR RADIO',
    subtitle: 'LIVE • Kishore Evergreen',
    streamUrl: 'https://stream.zeno.fm/0ghtfp8ztm0uv',
  },
  {
    name: 'GOLDY EVERGREEN',
    subtitle: 'LIVE • Purane Geet',
    streamUrl: 'https://stream.zeno.fm/n2fd0edh9k8uv',
  },
  {
    name: 'RADIO RETRO BOLLYWOOD',
    subtitle: 'LIVE • Retro Hindi',
    streamUrl: 'https://stream.zeno.fm/v2zfmxef798uv',
  },
  {
    name: '60s FOREVER',
    subtitle: 'LIVE • Sixties Hindi',
    streamUrl: 'https://stream.zeno.fm/btrks671ynhvv',
  },
  {
    name: 'SUBURBS OF GOA',
    subtitle: 'LIVE • Desi Electronic & World',
    streamUrl: 'https://ice2.somafm.com/suburbsofgoa-128-mp3',
  },
  {
    name: 'GROOVE SALAD FM',
    subtitle: 'LIVE • Chillout & Ambient',
    streamUrl: 'https://ice2.somafm.com/groovesalad-128-mp3',
  },
  {
    name: 'NIGHTRIDE SYNTH',
    subtitle: 'LIVE • GTA 6 Synthwave',
    streamUrl: 'https://ice2.somafm.com/vaporwaves-128-mp3',
  },
  {
    name: 'RADIO OFF',
    subtitle: 'Audio Off',
    streamUrl: null,
  },
];

export class GtaSystems {
  private wantedHeat = 0;
  private wantedStars = 0;
  private lastCrimeTime = 0;
  private elapsed = 0;

  private stations: RadioStation[] = [...DEFAULT_STATIONS];
  private radioIndex = DEFAULT_STATIONS.length - 1; // Starts Off
  private liveAudio: HTMLAudioElement | null = null;
  private liveIndiaFetched = false;
  private radioPanelOpen = false;
  private detectedCity = 'India';
  private detectedCountryCode = 'IN';

  private currentZone = '';
  private zoneBannerTimer = 0;
  private radioBannerTimer = 0;
  private wastedTimer = 0;
  private bloodFlashTimer = 0;
  private onTeleport?: (spot: TeleportSpot) => void;

  private container: HTMLDivElement;
  private styleEl: HTMLStyleElement;
  private starsRowEl: HTMLDivElement;
  private starEls: HTMLSpanElement[] = [];
  private giantBadgeEl: HTMLDivElement;
  private weatherBadgeEl: HTMLDivElement;
  private policeStrobeEl: HTMLDivElement;
  private bloodFlashEl: HTMLDivElement;
  private zoneBannerEl: HTMLDivElement;
  private zoneNameEl: HTMLDivElement;
  private radioPillEl: HTMLDivElement;
  private radioNameEl: HTMLDivElement;
  private radioSubEl: HTMLDivElement;
  private radioPanelEl: HTMLDivElement;
  private teleportBarEl: HTMLDivElement;
  private wastedOverlayEl: HTMLDivElement;

  constructor(onTeleport?: (spot: TeleportSpot) => void) {
    this.onTeleport = onTeleport;
    this.styleEl = document.createElement('style');
    this.styleEl.id = 'gta-hud-overlay-styles';
    this.styleEl.textContent = `
      #gta-hud-overlay {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 12;
        font-family: 'DM Sans', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
      }
      .gta-wanted-wrap {
        position: absolute;
        top: 64px;
        left: 16px;
        display: flex;
        align-items: center;
        gap: 6px;
        background: rgba(10, 14, 22, 0.72);
        border: 1px solid rgba(255, 255, 255, 0.14);
        backdrop-filter: blur(10px);
        padding: 6px 12px;
        border-radius: 999px;
        opacity: 0;
        transform: translateY(-4px);
        transition: opacity 0.25s ease, transform 0.25s ease;
      }
      .gta-wanted-wrap.active {
        opacity: 1;
        transform: translateY(0);
      }
      .gta-star {
        font-size: 16px;
        color: rgba(255, 255, 255, 0.22);
        transition: color 0.15s ease, text-shadow 0.15s ease;
      }
      .gta-star.lit {
        color: #ff9933;
        text-shadow: 0 0 10px rgba(255, 153, 51, 0.9);
      }
      .gta-star.flash {
        color: #ef4444;
        text-shadow: 0 0 12px rgba(239, 68, 68, 0.95);
      }
      .gta-giant-badge {
        position: absolute;
        top: 104px;
        left: 16px;
        background: linear-gradient(135deg, rgba(234, 88, 12, 0.9), rgba(245, 158, 11, 0.9));
        border: 1px solid rgba(255, 255, 255, 0.35);
        color: #fff;
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.1em;
        padding: 6px 12px;
        border-radius: 999px;
        opacity: 0;
        transition: opacity 0.2s ease;
      }
      .gta-giant-badge.active {
        opacity: 1;
      }
      .gta-zone-banner {
        position: absolute;
        bottom: 224px;
        right: 20px;
        text-align: right;
        opacity: 0;
        transform: translateX(16px);
        transition: opacity 0.35s ease, transform 0.35s ease;
      }
      .gta-zone-banner.visible {
        opacity: 1;
        transform: translateX(0);
      }
      .gta-zone-kicker {
        font-size: 10px;
        font-weight: 800;
        letter-spacing: 0.2em;
        color: #ff9933;
        text-shadow: 0 2px 6px rgba(0, 0, 0, 0.8);
      }
      .gta-zone-title {
        font-size: 20px;
        font-weight: 900;
        letter-spacing: 0.05em;
        color: #ffffff;
        text-shadow: 0 3px 12px rgba(0, 0, 0, 0.85);
      }
      .gta-radio-pill {
        position: absolute;
        top: 66px;
        left: 50%;
        transform: translateX(-50%) translateY(-8px);
        background: rgba(12, 16, 26, 0.88);
        border: 1px solid rgba(255, 153, 51, 0.5);
        backdrop-filter: blur(12px);
        border-radius: 14px;
        padding: 8px 18px;
        text-align: center;
        opacity: 0;
        transition: opacity 0.25s ease, transform 0.25s ease;
        box-shadow: 0 14px 32px rgba(0, 0, 0, 0.5);
      }
      .gta-radio-pill.visible {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }
      .gta-radio-name {
        font-size: 13px;
        font-weight: 800;
        letter-spacing: 0.08em;
        color: #ffffff;
      }
      .gta-radio-sub {
        font-size: 10.5px;
        font-weight: 600;
        color: #ffbe76;
        margin-top: 2px;
      }
      .gta-radio-controls {
        position: absolute;
        top: 66px;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(10, 14, 22, 0.92);
        border: 1px solid rgba(255, 255, 255, 0.16);
        backdrop-filter: blur(12px);
        border-radius: 14px;
        padding: 10px 12px;
        display: none;
        flex-direction: column;
        gap: 8px;
        width: 290px;
        pointer-events: auto;
        box-shadow: 0 16px 36px rgba(0, 0, 0, 0.55);
      }
      .gta-radio-controls.open {
        display: flex;
      }
      .gta-radio-row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .gta-radio-btn {
        background: rgba(255, 255, 255, 0.1);
        border: 1px solid rgba(255, 255, 255, 0.18);
        color: #fff;
        border-radius: 8px;
        padding: 5px 9px;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      .gta-radio-btn:hover {
        background: rgba(255, 153, 51, 0.35);
      }
      .gta-radio-input {
        flex: 1;
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.2);
        color: #fff;
        border-radius: 8px;
        padding: 5px 8px;
        font-size: 11px;
        outline: none;
        user-select: text;
      }
      .gta-wasted {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        background: rgba(120, 12, 12, 0.42);
        backdrop-filter: grayscale(85%) blur(3px);
        opacity: 0;
        transition: opacity 0.28s ease;
      }
      .gta-wasted.visible {
        opacity: 1;
      }
      .gta-wasted-title {
        font-size: 64px;
        font-weight: 900;
        letter-spacing: 0.14em;
        color: #ef4444;
        text-shadow: 0 6px 28px rgba(0, 0, 0, 0.9);
      }
      .gta-wasted-sub {
        font-size: 14px;
        font-weight: 700;
        letter-spacing: 0.12em;
        color: #f8fafc;
        margin-top: 6px;
      }
      .gta-blood-flash {
        position: fixed;
        inset: 0;
        pointer-events: none;
        background: radial-gradient(circle at center, transparent 42%, rgba(185, 28, 28, 0.45) 85%, rgba(127, 29, 29, 0.78) 100%);
        opacity: 0;
        transition: opacity 0.1s ease-out;
      }
      .gta-blood-flash.active {
        opacity: 1;
      }
      .gta-police-strobe {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        height: 5px;
        pointer-events: none;
        opacity: 0;
        background: linear-gradient(90deg, #dc2626 0%, #2563eb 50%, #dc2626 100%);
        box-shadow: 0 0 18px #dc2626, 0 0 30px #2563eb;
        transition: opacity 0.2s ease;
      }
      .gta-police-strobe.active {
        opacity: 1;
        animation: gta-police-flash 0.35s infinite alternate;
      }
      @keyframes gta-police-flash {
        0% { filter: hue-rotate(0deg) brightness(1.2); }
        100% { filter: hue-rotate(180deg) brightness(1.8); }
      }
      .gta-impact-popup {
        position: fixed;
        left: 50%;
        top: 38%;
        transform: translate(-50%, -50%);
        color: #fff;
        background: #b91c1c;
        padding: 6px 14px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.08em;
        box-shadow: 0 4px 16px rgba(185, 28, 28, 0.5);
        pointer-events: none;
        animation: gta-impact-float 0.9s cubic-bezier(0.16, 1, 0.3, 1) forwards;
      }
      @keyframes gta-impact-float {
        0% { transform: translate(-50%, -20%) scale(0.75); opacity: 0; }
        25% { transform: translate(-50%, -50%) scale(1.12); opacity: 1; }
        100% { transform: translate(-50%, -115%) scale(1); opacity: 0; }
      }
      .gta-weather-badge {
        position: absolute;
        top: 132px;
        left: 16px;
        background: rgba(15, 34, 58, 0.85);
        border: 1px solid rgba(96, 165, 250, 0.45);
        color: #bfdbfe;
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.08em;
        padding: 5px 11px;
        border-radius: 999px;
        opacity: 0;
        transition: opacity 0.25s ease;
      }
      .gta-weather-badge.active {
        opacity: 1;
      }
      .gta-teleport-bar {
        position: absolute;
        top: 176px;
        left: 16px;
        width: 152px;
        display: flex;
        flex-direction: column;
        gap: 5px;
        align-items: stretch;
        pointer-events: auto;
        background: rgba(13, 18, 27, 0.82);
        border: 1px solid rgba(227, 233, 243, 0.13);
        backdrop-filter: blur(16px) saturate(130%);
        padding: 8px;
        border-radius: 15px;
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.055);
      }
      .gta-tp-btn {
        width: 100%;
        text-align: left;
        background: rgba(230, 235, 243, 0.07);
        border: 1px solid rgba(227, 233, 243, 0.12);
        color: #e5e8ed;
        font: 600 11px 'DM Sans', 'Segoe UI', sans-serif;
        padding: 6px 10px;
        border-radius: 9px;
        cursor: pointer;
        transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
      }
      .gta-tp-btn:hover {
        background: rgba(243, 166, 74, 0.18);
        border-color: rgba(243, 166, 74, 0.4);
        color: #ffe0b6;
      }
      @media (max-width: 900px) {
        .gta-teleport-bar {
          top: 214px;
          left: 10px;
        }
      }
    `;
    document.head.appendChild(this.styleEl);

    this.container = document.createElement('div');
    this.container.id = 'gta-hud-overlay';

    this.starsRowEl = document.createElement('div');
    this.starsRowEl.className = 'gta-wanted-wrap';
    for (let i = 0; i < 5; i++) {
      const s = document.createElement('span');
      s.className = 'gta-star';
      s.textContent = '★';
      this.starEls.push(s);
      this.starsRowEl.appendChild(s);
    }

    this.giantBadgeEl = document.createElement('div');
    this.giantBadgeEl.className = 'gta-giant-badge';
    this.giantBadgeEl.textContent = 'GIANT TITAN MODE';

    this.zoneBannerEl = document.createElement('div');
    this.zoneBannerEl.className = 'gta-zone-banner';
    const kicker = document.createElement('div');
    kicker.className = 'gta-zone-kicker';
    kicker.textContent = 'ENTERING ZONE';
    this.zoneNameEl = document.createElement('div');
    this.zoneNameEl.className = 'gta-zone-title';
    this.zoneBannerEl.append(kicker, this.zoneNameEl);

    this.radioPillEl = document.createElement('div');
    this.radioPillEl.className = 'gta-radio-pill';
    this.radioNameEl = document.createElement('div');
    this.radioNameEl.className = 'gta-radio-name';
    this.radioSubEl = document.createElement('div');
    this.radioSubEl.className = 'gta-radio-sub';
    this.radioPillEl.append(this.radioNameEl, this.radioSubEl);

    // Interactive Live Radio Panel (Channel Switcher + Location Nearby FM + Frequency/Station Search + Stream URL)
    this.radioPanelEl = document.createElement('div');
    this.radioPanelEl.className = 'gta-radio-controls';

    const row1 = document.createElement('div');
    row1.className = 'gta-radio-row';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'gta-radio-btn';
    prevBtn.textContent = '◀ Prev';
    prevBtn.onclick = () => this.stepRadio(-1);

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'gta-radio-btn';
    nextBtn.textContent = 'Next ▶';
    nextBtn.onclick = () => this.stepRadio(1);

    const nearbyBtn = document.createElement('button');
    nearbyBtn.type = 'button';
    nearbyBtn.className = 'gta-radio-btn';
    nearbyBtn.textContent = '📍 Nearby';
    nearbyBtn.onclick = () => void this.autoSearchNearbyStations(true);

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'gta-radio-btn';
    stopBtn.textContent = '⏹ Stop';
    stopBtn.onclick = () => this.stopRadio();

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gta-radio-btn';
    closeBtn.textContent = '✕';
    closeBtn.onclick = () => this.toggleRadioPanel(false);

    row1.append(prevBtn, nextBtn, nearbyBtn, stopBtn, closeBtn);

    // Live Frequency / Station Search (e.g. "103.4", "98.3", "Mirchi", "Delhi")
    const rowSearch = document.createElement('div');
    rowSearch.className = 'gta-radio-row';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'gta-radio-input';
    searchInput.placeholder = 'Search FM (e.g. 103.4, Mirchi, City)...';
    const tuneBtn = document.createElement('button');
    tuneBtn.type = 'button';
    tuneBtn.className = 'gta-radio-btn';
    tuneBtn.textContent = 'Tune';
    const runSearch = () => {
      const q = searchInput.value.trim();
      if (q) void this.searchLiveRadio(q);
    };
    tuneBtn.onclick = runSearch;
    searchInput.onkeydown = (e) => {
      if (e.key === 'Enter') runSearch();
    };
    rowSearch.append(searchInput, tuneBtn);

    const row2 = document.createElement('div');
    row2.className = 'gta-radio-row';
    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.className = 'gta-radio-input';
    urlInput.placeholder = 'Paste live MP3/AAC stream URL...';
    const playUrlBtn = document.createElement('button');
    playUrlBtn.type = 'button';
    playUrlBtn.className = 'gta-radio-btn';
    playUrlBtn.textContent = 'Play';
    playUrlBtn.onclick = () => {
      const val = urlInput.value.trim();
      if (val) {
        this.playCustomStream('CUSTOM LIVE FM', 'LIVE • User URL', val);
      }
    };
    row2.append(urlInput, playUrlBtn);
    this.radioPanelEl.append(row1, rowSearch, row2);

    this.wastedOverlayEl = document.createElement('div');
    this.wastedOverlayEl.className = 'gta-wasted';
    const wTitle = document.createElement('div');
    wTitle.className = 'gta-wasted-title';
    wTitle.textContent = 'WASTED';
    const wSub = document.createElement('div');
    wSub.className = 'gta-wasted-sub';
    wSub.textContent = 'RESPAWNING AT TAJ PLAZA...';
    this.wastedOverlayEl.append(wTitle, wSub);

    this.policeStrobeEl = document.createElement('div');
    this.policeStrobeEl.className = 'gta-police-strobe';

    this.bloodFlashEl = document.createElement('div');
    this.bloodFlashEl.className = 'gta-blood-flash';

    this.weatherBadgeEl = document.createElement('div');
    this.weatherBadgeEl.className = 'gta-weather-badge';
    this.weatherBadgeEl.textContent = 'MONSOON RAIN • K TO TOGGLE';

    this.teleportBarEl = document.createElement('div');
    this.teleportBarEl.className = 'gta-teleport-bar';
    for (const spot of TELEPORT_SPOTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gta-tp-btn';
      btn.textContent = spot.label;
      btn.onclick = () => this.onTeleport?.(spot);
      this.teleportBarEl.appendChild(btn);
    }

    this.container.append(
      this.policeStrobeEl,
      this.bloodFlashEl,
      this.starsRowEl,
      this.giantBadgeEl,
      this.weatherBadgeEl,
      this.zoneBannerEl,
      this.radioPillEl,
      this.radioPanelEl,
      this.teleportBarEl,
      this.wastedOverlayEl,
    );
    document.body.appendChild(this.container);

    void this.autoSearchNearbyStations(false);
  }

  private async autoSearchNearbyStations(autoPlay: boolean): Promise<void> {
    if (this.liveIndiaFetched && !autoPlay) return;
    this.liveIndiaFetched = true;
    if (autoPlay) this.showRadioBanner('LOCATING...', 'Finding nearby live FM stations');

    try {
      const locRes = await fetch('https://ipwho.is/');
      if (locRes.ok) {
        const loc = (await locRes.json()) as {
          success?: boolean;
          country_code?: string;
          city?: string;
          region?: string;
        };
        if (loc.success !== false && loc.country_code) {
          this.detectedCountryCode = loc.country_code.toUpperCase();
          this.detectedCity = loc.city || loc.region || this.detectedCountryCode;
        }
      }
    } catch {
      // Fallback to IN
    }

    try {
      const cc = encodeURIComponent(this.detectedCountryCode);
      const res = await fetch(
        `https://de1.api.radio-browser.info/json/stations/bycountrycodeexact/${cc}?limit=40&order=clickcount&reverse=true&hidebroken=true`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as Array<{
        name?: string;
        state?: string;
        url_resolved?: string;
        codec?: string;
        bitrate?: number;
      }>;

      const seen = new Set(this.stations.map((s) => s.streamUrl));
      const nearby: RadioStation[] = [];
      const cityLower = this.detectedCity.toLowerCase();

      // Prioritize stations mentioning user's city/region first
      const sorted = [...data].sort((a, b) => {
        const aHit = `${a.name || ''} ${a.state || ''}`.toLowerCase().includes(cityLower) ? 1 : 0;
        const bHit = `${b.name || ''} ${b.state || ''}`.toLowerCase().includes(cityLower) ? 1 : 0;
        return bHit - aHit;
      });

      for (const st of sorted) {
        const url = st.url_resolved;
        if (!url || !url.startsWith('https://')) continue;
        if (/\.m3u8(\?|$)/i.test(url)) continue;
        if (seen.has(url)) continue;
        seen.add(url);
        const bitrate = st.bitrate ? ` ${st.bitrate}k` : '';
        nearby.push({
          name: (st.name || `${this.detectedCity} FM`).trim().slice(0, 24).toUpperCase(),
          subtitle: `NEARBY (${this.detectedCity}) • ${st.codec || 'LIVE'}${bitrate}`,
          streamUrl: url,
        });
        if (nearby.length >= 14) break;
      }

      if (nearby.length === 0) {
        if (autoPlay) this.showRadioBanner('NO NEARBY FM', 'Try searching e.g. 103.4 or Mirchi');
        return;
      }

      const offIndex = this.stations.length - 1;
      const wasOff = this.radioIndex >= offIndex;
      this.stations = [...nearby, ...this.stations.slice(0, offIndex), this.stations[offIndex]];
      if (autoPlay) {
        this.radioIndex = 0;
        const st = this.stations[0];
        if (st.streamUrl) this.playCustomStream(st.name, st.subtitle, st.streamUrl);
      } else {
        this.radioIndex = wasOff ? this.stations.length - 1 : this.radioIndex;
      }
    } catch {
      if (autoPlay) this.showRadioBanner('SEARCH FAILED', 'Check internet connection');
    }
  }

  private async searchLiveRadio(query: string): Promise<void> {
    this.showRadioBanner(`TUNING ${query.toUpperCase()}`, 'Searching live FM directory...');
    try {
      const q = encodeURIComponent(query);
      const res = await fetch(
        `https://de1.api.radio-browser.info/json/stations/search?name=${q}&hidebroken=true&limit=20&order=clickcount&reverse=true`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as Array<{
        name?: string;
        countrycode?: string;
        url_resolved?: string;
        codec?: string;
        bitrate?: number;
      }>;

      const matches: RadioStation[] = [];
      for (const st of data) {
        const url = st.url_resolved;
        if (!url || !url.startsWith('https://')) continue;
        if (/\.m3u8(\?|$)/i.test(url)) continue;
        const bitrate = st.bitrate ? ` ${st.bitrate}k` : '';
        matches.push({
          name: (st.name || query).trim().slice(0, 24).toUpperCase(),
          subtitle: `LIVE (${st.countrycode || 'FM'}) • ${st.codec || 'STREAM'}${bitrate}`,
          streamUrl: url,
        });
        if (matches.length >= 6) break;
      }

      if (matches.length === 0) {
        this.showRadioBanner('NOT FOUND', `No live HTTPS stream for "${query}"`);
        return;
      }

      const offStation = this.stations[this.stations.length - 1];
      const existing = this.stations.slice(0, -1).filter((s) => !matches.some((m) => m.streamUrl === s.streamUrl));
      this.stations = [...matches, ...existing, offStation];
      this.radioIndex = 0;
      const chosen = this.stations[0];
      if (chosen.streamUrl) {
        this.playCustomStream(chosen.name, chosen.subtitle, chosen.streamUrl);
      }
    } catch {
      this.showRadioBanner('TUNER ERROR', 'Could not reach live radio directory');
    }
  }

  public setMonsoonActive(active: boolean): void {
    this.weatherBadgeEl.classList.toggle('active', active);
  }

  public triggerBloodFlash(label?: string): void {
    this.bloodFlashTimer = 0.28;
    this.bloodFlashEl.classList.add('active');
    if (label) {
      const pop = document.createElement('div');
      pop.className = 'gta-impact-popup';
      pop.textContent = label;
      this.container.appendChild(pop);
      setTimeout(() => pop.remove(), 900);
    }
  }

  public setGiantActive(active: boolean, remainingSec: number): void {
    this.giantBadgeEl.classList.toggle('active', active);
    if (active) {
      this.giantBadgeEl.textContent = `GIANT TITAN POWER • ${Math.ceil(remainingSec)}s (G)`;
    }
  }

  public reportCrash(intensity: number): void {
    this.wantedHeat = Math.min(5.0, this.wantedHeat + intensity * 1.45);
    this.lastCrimeTime = this.elapsed;
  }

  public triggerWasted(): void {
    this.wastedTimer = 2.4;
    this.wastedOverlayEl.classList.add('visible');
    this.wantedHeat = 0;
  }

  public toggleRadioPanel(force?: boolean): void {
    this.radioPanelOpen = force !== undefined ? force : !this.radioPanelOpen;
    this.radioPanelEl.classList.toggle('open', this.radioPanelOpen);
  }

  /** Silence the radio without hunting for the OFF entry in the station list. */
  public stopRadio(): void {
    this.stopRadioAudio();
    this.radioIndex = this.stations.length - 1;
    this.showRadioBanner('RADIO OFF', 'Press R to play again');
  }

  public get radioIsPlaying(): boolean {
    return this.liveAudio !== null;
  }

  public cycleRadio(): void {
    this.stepRadio(1);
    this.toggleRadioPanel(true);
  }

  private stepRadio(delta: number): void {
    this.radioIndex = (this.radioIndex + delta + this.stations.length) % this.stations.length;
    const station = this.stations[this.radioIndex];
    if (!station.streamUrl) {
      this.stopRadioAudio();
      this.showRadioBanner(station.name, 'Audio Off');
      return;
    }
    this.playCustomStream(station.name, station.subtitle, station.streamUrl);
  }

  private playCustomStream(name: string, subtitle: string, url: string): void {
    this.stopRadioAudio();
    this.showRadioBanner(name, 'Connecting live stream...');

    // No crossOrigin attribute on purpose: setting it would force a CORS
    // preflight and break every icecast host that omits the headers. Plain
    // <audio> playback is cross-origin-safe without it.
    const audio = new Audio();
    audio.preload = 'none';
    audio.volume = 0.5;
    this.liveAudio = audio;
    audio.onplaying = () => {
      this.showRadioBanner(name, subtitle);
    };
    audio.onerror = () => {
      this.showRadioBanner(name, 'Stream down — press R for next station');
    };
    audio.src = url;
    void audio.play().catch(() => {
      this.showRadioBanner(name, 'Tap Next to allow audio');
    });
  }

  private showRadioBanner(name: string, sub: string): void {
    this.radioNameEl.textContent = name;
    this.radioSubEl.textContent = sub;
    this.radioBannerTimer = 3.6;
    this.radioPillEl.classList.add('visible');
  }

  private stopRadioAudio(): void {
    if (this.liveAudio) {
      this.liveAudio.pause();
      this.liveAudio.src = '';
      this.liveAudio = null;
    }
  }

  private detectZone(pos: THREE.Vector3): string {
    if (pos.z < -18 && Math.abs(pos.x) < 42) return 'TAJ MAHAL HERITAGE ZONE';
    if (pos.z > 76 && Math.abs(pos.x) < 42) return 'INDIA GATE • RAJPATH PLAZA';
    if (Math.abs(pos.z - 14) < 16 && Math.abs(pos.x) < 68) return 'MG BAZAAR AVENUE';
    if (Math.abs(pos.x) < 16 && pos.z >= 32 && pos.z <= 74) return 'CITY CHOWK';
    if (pos.z >= 24 && pos.z <= 82 && Math.abs(pos.x) >= 16 && Math.abs(pos.x) <= 72) return 'GULMOHAR COLONY';
    return 'HIGHWAY LOOP';
  }

  public update(
    dt: number,
    pos: THREE.Vector3,
    speedMps: number,
    isDriving: boolean,
    _hornPressed: boolean,
    radioPressed: boolean,
  ): void {
    this.elapsed += dt;

    if (radioPressed) {
      this.cycleRadio();
    }

    if (this.wastedTimer > 0) {
      this.wastedTimer = Math.max(0, this.wastedTimer - dt);
      if (this.wastedTimer === 0) {
        this.wastedOverlayEl.classList.remove('visible');
      }
    }

    if (isDriving && speedMps > 29) {
      this.wantedHeat = Math.min(5.0, this.wantedHeat + dt * 0.22);
      this.lastCrimeTime = this.elapsed;
    } else if (this.elapsed - this.lastCrimeTime > 7.0 && this.wantedHeat > 0) {
      this.wantedHeat = Math.max(0, this.wantedHeat - dt * 0.45);
    }

    if (this.bloodFlashTimer > 0) {
      this.bloodFlashTimer = Math.max(0, this.bloodFlashTimer - dt);
      if (this.bloodFlashTimer === 0) {
        this.bloodFlashEl.classList.remove('active');
      }
    }

    this.wantedStars = Math.ceil(this.wantedHeat);
    this.starsRowEl.classList.toggle('active', this.wantedStars > 0);
    this.policeStrobeEl.classList.toggle('active', this.wantedStars > 0);
    const flashOn = Math.floor(this.elapsed * 4) % 2 === 0;
    for (let i = 0; i < 5; i++) {
      const lit = i < this.wantedStars;
      this.starEls[i].classList.toggle('lit', lit && !flashOn);
      this.starEls[i].classList.toggle('flash', lit && flashOn);
    }

    const zone = this.detectZone(pos);
    if (zone !== this.currentZone) {
      this.currentZone = zone;
      this.zoneNameEl.textContent = zone;
      this.zoneBannerTimer = 3.4;
      this.zoneBannerEl.classList.add('visible');
    } else if (this.zoneBannerTimer > 0) {
      this.zoneBannerTimer = Math.max(0, this.zoneBannerTimer - dt);
      if (this.zoneBannerTimer === 0) {
        this.zoneBannerEl.classList.remove('visible');
      }
    }

    if (this.radioBannerTimer > 0) {
      this.radioBannerTimer = Math.max(0, this.radioBannerTimer - dt);
      if (this.radioBannerTimer === 0) {
        this.radioPillEl.classList.remove('visible');
      }
    }
  }

  public dispose(): void {
    this.stopRadioAudio();
    this.container.remove();
    this.styleEl.remove();
  }
}
