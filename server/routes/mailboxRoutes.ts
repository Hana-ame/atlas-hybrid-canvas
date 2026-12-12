/**
 * @file server/routes/mailboxRoutes.ts
 * @description 后端共享邮件库 REST API（GET / POST / DELETE /api/mailbox）。
 */

import type express from 'express';
import { normalizeBoxId, type MailboxStore } from '../storage/mailboxStore';

export interface MailboxRoutesDeps {
  app: express.Express;
  mailboxStore: MailboxStore;
  /** 读邮件：与 /api/storage 读同一道门禁（不得裸奔，邮件里可能含房间内的业务数据）。 */
  requireReadAuth: express.RequestHandler;
  /** 追加邮件：与上传同一道门禁，避免成为匿名公开写入的中继。 */
  requireWriteAuth: express.RequestHandler;
  /** 清空整个 box：破坏性操作，按管理员级门禁处理。 */
  requireClearAuth: express.RequestHandler;
}

export function registerMailboxRoutes({
  app,
  mailboxStore,
  requireReadAuth,
  requireWriteAuth,
  requireClearAuth,
}: MailboxRoutesDeps): void {
  app.get('/api/mailbox', requireReadAuth, async (req, res) => {
    try {
      const box = normalizeBoxId(typeof req.query.box === 'string' ? req.query.box : 'default');
      const sinceSeq = Number(req.query.since ?? 0) || 0;
      const limit = Number(req.query.limit ?? 100) || 100;
      const mails = await mailboxStore.listMails(box, { sinceSeq, limit });
      const latestSeq = mails.length > 0 ? mails[mails.length - 1].seq : sinceSeq;
      res.json({ ok: true, box, count: mails.length, latestSeq, mails });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/mailbox', requireWriteAuth, async (req, res) => {
    try {
      const bodyObj = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const box = normalizeBoxId(
        typeof bodyObj.box === 'string'
          ? bodyObj.box
          : typeof req.query.box === 'string'
            ? req.query.box
            : 'default'
      );
      const mail = await mailboxStore.appendMail(box, {
        from: typeof bodyObj.from === 'string' ? bodyObj.from : undefined,
        to: (bodyObj.to as string[] | string | undefined),
        cc: (bodyObj.cc as string[] | string | undefined),
        subject: typeof bodyObj.subject === 'string' ? bodyObj.subject : undefined,
        body: typeof bodyObj.body === 'string' ? bodyObj.body : String(bodyObj.text ?? bodyObj.content ?? ''),
      });
      res.status(201).json({ ok: true, box, mail });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('不能为空') ? 400 : 500).json({ ok: false, error: msg });
    }
  });

  app.delete('/api/mailbox', requireClearAuth, async (req, res) => {
    try {
      const box = normalizeBoxId(typeof req.query.box === 'string' ? req.query.box : 'default');
      await mailboxStore.clearMails(box);
      res.json({ ok: true, box });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
