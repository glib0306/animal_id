'use strict';
// Administration of the ERP integration (session users with integrations.manage).
const express = require('express');

module.exports = function (ctx) {
  const { auth, integration, iims } = ctx;
  const r = express.Router();
  const can = auth.can('integrations.manage');

  r.get('/integrations', can, (req, res) => {
    res.json({
      scopes: integration.SCOPES, event_types: integration.EVENT_TYPES,
      keys: integration.listKeys(), webhooks: integration.listWebhooks(), exchange: integration.exchangeStatus(),
      iims: iims.status(),
    });
  });

  // The full key is returned once, here, and never stored.
  r.post('/integrations/keys', can, (req, res) => {
    res.status(201).json(integration.createKey(req.body.name, req.body.scopes, req.user.id));
  });
  r.delete('/integrations/keys/:id', can, (req, res) => {
    integration.revokeKey(Number(req.params.id), req.user.id);
    res.json({ ok: true });
  });

  // The signing secret is returned once, here.
  r.post('/integrations/webhooks', can, (req, res) => res.status(201).json(integration.createWebhook(req.body, req.user.id)));
  r.patch('/integrations/webhooks/:id', can, (req, res) => res.json(integration.updateWebhook(Number(req.params.id), req.body, req.user.id)));
  r.delete('/integrations/webhooks/:id', can, (req, res) => {
    integration.deleteWebhook(Number(req.params.id), req.user.id);
    res.json({ ok: true });
  });
  r.post('/integrations/webhooks/:id/deliver', can, async (req, res, next) => {
    try {
      const result = await integration.deliverOnce(Number(req.params.id));
      res.json({ result, webhook: integration.listWebhooks().find((w) => w.id === Number(req.params.id)) });
    } catch (e) { next(e); }
  });

  r.patch('/integrations/exchange', can, (req, res) => res.json(integration.updateExchange(req.body, req.user.id)));
  r.post('/integrations/exchange/run', can, (req, res) => {
    const actor = { via: 'file', userId: req.user.id };
    const imported = integration.importOnce(actor);
    const exported = req.body.export === false ? null : integration.exportOnce();
    res.json({ imported, exported, exchange: integration.exchangeStatus() });
  });

  // Livestock IIMS connector (MES animal register -> ABIS).
  r.patch('/integrations/iims', can, (req, res) => res.json(iims.update(req.body, req.user.id)));
  r.post('/integrations/iims/run', can, async (req, res, next) => {
    try { res.json(await iims.runOnce({ via: 'iims', userId: req.user.id })); } catch (e) { next(e); }
  });

  return r;
};
