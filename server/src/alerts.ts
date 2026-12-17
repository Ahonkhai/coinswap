/**
 * Operator alerts to a private Telegram chat. Optional: without a bot token
 * they are only logged. Never include keys, seed words or order links.
 */
export class Alerts {
  private lastSent = new Map<string, number>();

  constructor(private opts: { botToken: string; chatId: string }, private fetchFn: typeof fetch = fetch) {}

  async send(text: string, dedupeKey?: string, dedupeMs = 6 * 3_600_000) {
    if (dedupeKey) {
      const last = this.lastSent.get(dedupeKey) ?? 0;
      if (Date.now() - last < dedupeMs) return;
      this.lastSent.set(dedupeKey, Date.now());
    }
    console.log(`[alert] ${text}`);
    if (!this.opts.botToken || !this.opts.chatId) return;
    try {
      await this.fetchFn(`https://api.telegram.org/bot${this.opts.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: this.opts.chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      console.error('Telegram alert failed:', (e as Error).message);
    }
  }
}
