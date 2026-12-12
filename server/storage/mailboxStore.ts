/**
 * @file server/storage/mailboxStore.ts
 * @description 后端共享邮件库持久化存储（零外部依赖 WAL-JSONL）。
 * 所有画布上的 mailbox 卡片按 boxId 共享同一个后端邮件库：
 * 收到邮件即追加落盘，任意位置拖出的 mailbox 卡片均可读取同一份邮件流。
 */

import fs from 'node:fs';
import path from 'node:path';

export interface MailboxMessage {
  seq: number;
  id: string;
  ts: number;
  box: string;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
}

export interface AppendMailInput {
  from?: string;
  to?: string[] | string;
  cc?: string[] | string;
  subject?: string;
  body: string;
}

export interface MailboxStore {
  listMails(boxId?: string, opts?: { sinceSeq?: number; limit?: number }): Promise<MailboxMessage[]>;
  appendMail(boxId: string | undefined, input: AppendMailInput): Promise<MailboxMessage>;
  clearMails(boxId?: string): Promise<void>;
}

const MAX_BOX_ID_LEN = 64;
const MAX_MAILS_PER_BOX = 500;
const MAX_BODY_CHARS = 32 * 1024;

export function normalizeBoxId(raw?: string): string {
  const cleaned = String(raw ?? 'default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_')
    .slice(0, MAX_BOX_ID_LEN);
  return cleaned || 'default';
}

function normalizeRecipientList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 32);
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,;，；\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 32);
  }
  return [];
}

export function createMailboxStore(dataDir: string): MailboxStore {
  const mailboxDir = path.join(dataDir, 'mailbox');
  const cache = new Map<string, MailboxMessage[]>();
  const seqMap = new Map<string, number>();

  const fileForBox = (box: string) => path.join(mailboxDir, `${box}.jsonl`);

  const ensureLoaded = (box: string): MailboxMessage[] => {
    const cached = cache.get(box);
    if (cached) return cached;
    const fp = fileForBox(box);
    const items: MailboxMessage[] = [];
    let maxSeq = 0;
    if (fs.existsSync(fp)) {
      const raw = fs.readFileSync(fp, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as MailboxMessage;
          if (parsed && typeof parsed.seq === 'number' && typeof parsed.body === 'string') {
            items.push(parsed);
            if (parsed.seq > maxSeq) maxSeq = parsed.seq;
          }
        } catch {
          // 忽略损坏的尾部半行
        }
      }
    }
    const trimmedItems = items.length > MAX_MAILS_PER_BOX ? items.slice(-MAX_MAILS_PER_BOX) : items;
    cache.set(box, trimmedItems);
    seqMap.set(box, maxSeq);
    return trimmedItems;
  };

  return {
    async listMails(boxId?: string, opts?: { sinceSeq?: number; limit?: number }): Promise<MailboxMessage[]> {
      const box = normalizeBoxId(boxId);
      const items = ensureLoaded(box);
      const since = Number(opts?.sinceSeq ?? 0);
      const filtered = Number.isFinite(since) && since > 0 ? items.filter((m) => m.seq > since) : items;
      const limit = Math.max(1, Math.min(MAX_MAILS_PER_BOX, Number(opts?.limit ?? 100) || 100));
      return filtered.slice(-limit);
    },

    async appendMail(boxId: string | undefined, input: AppendMailInput): Promise<MailboxMessage> {
      const box = normalizeBoxId(boxId);
      const body = String(input.body ?? '').trim().slice(0, MAX_BODY_CHARS);
      if (!body) {
        throw new Error('邮件正文 body 不能为空');
      }
      const items = ensureLoaded(box);
      const nextSeq = (seqMap.get(box) ?? 0) + 1;
      seqMap.set(box, nextSeq);

      const from = String(input.from ?? 'anonymous').trim().slice(0, 64) || 'anonymous';
      const to = normalizeRecipientList(input.to);
      const cc = normalizeRecipientList(input.cc);
      const subject = String(input.subject ?? '').trim().slice(0, 160);

      const mail: MailboxMessage = {
        seq: nextSeq,
        id: `mail-${box}-${nextSeq}-${Date.now().toString(36)}`,
        ts: Date.now(),
        box,
        from,
        to,
        cc,
        subject,
        body,
      };

      items.push(mail);
      if (items.length > MAX_MAILS_PER_BOX) {
        items.splice(0, items.length - MAX_MAILS_PER_BOX);
      }

      fs.mkdirSync(mailboxDir, { recursive: true });
      fs.appendFileSync(fileForBox(box), JSON.stringify(mail) + '\n', 'utf8');
      return mail;
    },

    async clearMails(boxId?: string): Promise<void> {
      const box = normalizeBoxId(boxId);
      cache.set(box, []);
      seqMap.set(box, 0);
      const fp = fileForBox(box);
      if (fs.existsSync(fp)) {
        fs.unlinkSync(fp);
      }
    },
  };
}
