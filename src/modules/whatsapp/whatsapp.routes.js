const express = require('express');
const router = express.Router();
const axios = require('axios');
const { verifyWebhook, handleWebhookEvent } = require('./whatsapp.webhook');
const {
  sendTestMessage,
  getCredentials,
  sendTextMessage,
  sendImageMessage,
  checkNumbers,
} = require('./whatsapp.service');
const auth = require('../../middleware/auth');
const asyncHandler = require('../../utils/asyncHandler');
const ApiError = require('../../utils/apiError');
const { healthLimiter } = require('../../middleware/rateLimiter');
const Campaign = require('../campaigns/campaign.model');
const WhatsAppMessage = require('../campaigns/message.model');

// ─── Webhook – no auth (called by Meta) ─────────────────────────
router.get('/webhook', verifyWebhook);
router.post('/webhook', handleWebhookEvent);

// ─── Send text message (reply) ──────────────────────────────────
router.post('/send-text', auth, asyncHandler(async (req, res) => {
  const { phone, text } = req.body;
  if (!phone || !text) throw new ApiError(400, 'Phone and text are required');

  const normalizedPhone = phone.replace(/\D/g, '');
  const result = await sendTextMessage(normalizedPhone, text);

  // Save outgoing message in all matching campaigns
  const campaigns = await Campaign.find({ 'recipients.phone': normalizedPhone });
  for (const campaign of campaigns) {
    const recipient = campaign.recipients.find(r => r.phone === normalizedPhone);
    if (recipient) {
      await WhatsAppMessage.create({
        campaignId: campaign._id,
        recipientId: recipient._id,
        phone: normalizedPhone,
        direction: 'outgoing',
        body: text,
        whatsappMessageId: result.messages?.[0]?.id,
        timestamp: new Date(),
      });
    }
  }

  res.json({ success: true, data: result });
}));

// ─── Send image message (reply) ─────────────────────────────────
router.post('/send-image', auth, asyncHandler(async (req, res) => {
  const { phone, imageUrl, caption } = req.body;
  if (!phone || !imageUrl) throw new ApiError(400, 'Phone and imageUrl are required');

  const normalizedPhone = phone.replace(/\D/g, '');
  const result = await sendImageMessage(normalizedPhone, imageUrl, caption || '');

  // Save outgoing image message in all matching campaigns
  const campaigns = await Campaign.find({ 'recipients.phone': normalizedPhone });
  for (const campaign of campaigns) {
    const recipient = campaign.recipients.find(r => r.phone === normalizedPhone);
    if (recipient) {
      await WhatsAppMessage.create({
        campaignId: campaign._id,
        recipientId: recipient._id,
        phone: normalizedPhone,
        direction: 'outgoing',
        body: caption || '',
        mediaUrl: imageUrl,
        whatsappMessageId: result.messages?.[0]?.id,
        timestamp: new Date(),
      });
    }
  }

  res.json({ success: true, data: result });
}));

// ─── Health check – cached + rate limited ───────────────────────
// The result (success OR failure) is cached for 60 s per process so a
// flood of requests can only ever trigger one outbound Meta API call
// per minute. Combined with healthLimiter, this makes the endpoint
// safe against runaway frontend pollers and external uptime monitors.
const HEALTH_CACHE_TTL_MS = 60 * 1000; // 60 seconds
let healthCache = { body: null, status: 200, expiresAt: 0 };

router.get('/health', healthLimiter, async (req, res) => {
  const now = Date.now();

  // Serve cached response while still fresh
  if (healthCache.body && now < healthCache.expiresAt) {
    return res.status(healthCache.status).json(healthCache.body);
  }

  try {
    const { phoneNumberId, accessToken } = await getCredentials();

    const url = `https://graph.facebook.com/v25.0/${phoneNumberId}`;
    const response = await axios.get(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 5000,
    });

    if (response.data && response.data.id) {
      const body = {
        status: 'ok',
        service: 'whatsapp',
        details: 'API credentials valid',
        phoneNumberId: response.data.id,
        displayPhoneNumber: response.data.display_phone_number,
      };
      healthCache = { body, status: 200, expiresAt: now + HEALTH_CACHE_TTL_MS };
      return res.json(body);
    }

    throw new Error('Invalid API response');
  } catch (error) {
    console.error('WhatsApp health check failed:', error.message);

    const body = {
      status: 'error',
      service: 'whatsapp',
      details:
        error.response?.data?.error?.message ||
        error.message ||
        'Unable to verify WhatsApp API credentials',
    };

    // Cache failures too — otherwise a broken credential triggers
    // a Meta API call on every single poll.
    healthCache = { body, status: 503, expiresAt: now + HEALTH_CACHE_TTL_MS };
    return res.status(503).json(body);
  }
});

// ─── Check numbers – protected ──────────────────────────────────
router.post('/check-numbers', auth, asyncHandler(async (req, res) => {
  const { phones } = req.body;
  if (!Array.isArray(phones) || phones.length === 0) {
    return res.status(400).json({ success: false, message: 'phones array is required' });
  }
  const results = await checkNumbers(phones);
  res.json({ success: true, results });
}));

// ─── Test send – protected ──────────────────────────────────────
router.post('/test-send', auth, asyncHandler(async (req, res) => {
  const { phone, templateName, variables } = req.body;
  await sendTestMessage(phone, templateName, variables);
  res.json({ success: true, message: 'Test message sent' });
}));

module.exports = router;