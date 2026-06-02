import express from 'express';

const {
  PORT = 3001,
  WEBHOOK_SECRET,
  ZENDESK_SUBDOMAIN,
  ZENDESK_EMAIL,
  ZENDESK_API_TOKEN,
  JIRA_INTEGRATION_ID,
  AUTO_LINKED_TAG = 'auto-linked'
} = process.env;

const requiredEnv = [
  'ZENDESK_SUBDOMAIN',
  'ZENDESK_EMAIL',
  'ZENDESK_API_TOKEN',
  'JIRA_INTEGRATION_ID'
];

function requireEnv() {
  const missing = requiredEnv.filter((key) => !process.env[key]);

  if (missing.length) {
    throw new Error(`Missing env vars: ${missing.join(', ')}`);
  }
}

const zendeskBaseUrl = `https://${ZENDESK_SUBDOMAIN}.zendesk.com`;

function getAuthHeaders() {
  const auth = Buffer.from(`${ZENDESK_EMAIL}/token:${ZENDESK_API_TOKEN}`).toString('base64');

  return {
    Authorization: `Basic ${auth}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
}

async function zendeskRequest(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(`${zendeskBaseUrl}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        ...getAuthHeaders(),
        ...(options.headers || {})
      }
    });

    const text = await response.text();
    const data = text ? parseJsonResponse(text) : null;

    if (!response.ok) {
      const message = data?.error || data?.description || response.statusText;
      throw new Error(`Zendesk API failed ${response.status}: ${message}`);
    }

    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function parseJsonResponse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { description: text };
  }
}

async function getTicket(ticketId) {
  const data = await zendeskRequest(`/api/v2/tickets/${ticketId}.json`);
  return data.ticket;
}

async function getJiraLinksForTicket(ticketId) {
  return zendeskRequest(
    `/api/v2/integrations/jira/${JIRA_INTEGRATION_ID}/ticket/${ticketId}/links`
  );
}

async function createJiraLinkForTicket({ issueId, issueKey, ticketId }) {
  return zendeskRequest(`/api/v2/integrations/jira/${JIRA_INTEGRATION_ID}/links`, {
    method: 'POST',
    body: JSON.stringify({
      link: {
        issue_id: String(issueId),
        issue_key: String(issueKey),
        ticket_id: String(ticketId)
      }
    })
  });
}

async function addTagsToTicket(ticketId, tags) {
  return zendeskRequest(`/api/v2/tickets/${ticketId}/tags`, {
    method: 'PUT',
    body: JSON.stringify({
      tags
    })
  });
}

function getTicketIdFromPayload(payload = {}) {
  return (
    payload.ticket_id ||
    payload.ticketId ||
    payload.incident_id ||
    payload.incidentId ||
    payload.ticket?.id ||
    payload.id
  );
}

function getIssueKey(issue) {
  return (
    issue.record_type ||
    issue.issue_key ||
    issue.key ||
    issue.summary?.find((item) => item.label === 'Issue Key')?.value
  );
}

async function syncIncidentJiraLinks(incidentTicketId) {
  const incidentTicket = await getTicket(incidentTicketId);
  const problemTicketId = incidentTicket.problem_id;

  if (!problemTicketId) {
    return {
      success: true,
      skipped: true,
      reason: 'Incident ticket has no problem_id',
      incidentTicketId
    };
  }

  const problemLinksResponse = await getJiraLinksForTicket(problemTicketId);
  const problemIssues = problemLinksResponse.linked_issues?.issues || [];

  if (!problemIssues.length) {
    return {
      success: true,
      skipped: true,
      reason: 'Problem ticket has no linked Jira issues',
      incidentTicketId,
      problemTicketId
    };
  }

  const incidentLinksResponse = await getJiraLinksForTicket(incidentTicketId);
  const existingIncidentIssues = incidentLinksResponse.linked_issues?.issues || [];
  const existingKeys = new Set(
    existingIncidentIssues
      .map((issue) => {
        const issueId = issue.record_id;
        const issueKey = getIssueKey(issue);
        return issueId && issueKey ? `${issueId}:${issueKey}` : null;
      })
      .filter(Boolean)
  );

  const results = [];

  for (const issue of problemIssues) {
    const issueId = issue.record_id;
    const issueKey = getIssueKey(issue);

    if (!issueId || !issueKey) {
      results.push({
        skipped: true,
        reason: 'Missing issue_id or issue_key'
      });
      continue;
    }

    const dedupeKey = `${issueId}:${issueKey}`;

    if (existingKeys.has(dedupeKey)) {
      results.push({
        skipped: true,
        reason: 'Already linked',
        issueId,
        issueKey
      });
      continue;
    }

    await createJiraLinkForTicket({
      issueId,
      issueKey,
      ticketId: incidentTicketId
    });

    existingKeys.add(dedupeKey);
    results.push({
      created: true,
      issueId,
      issueKey
    });
  }

  const createdCount = results.filter((result) => result.created).length;
  let tagAdded = null;

  if (createdCount > 0) {
    await addTagsToTicket(incidentTicketId, [AUTO_LINKED_TAG]);
    tagAdded = AUTO_LINKED_TAG;
  }

  return {
    success: true,
    incidentTicketId,
    problemTicketId,
    createdCount,
    tagAdded,
    totalProblemIssues: problemIssues.length,
    results
  };
}

requireEnv();

const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/webhooks/zendesk/incident-jira-links', async (req, res) => {
  try {
    if (WEBHOOK_SECRET && req.header('x-webhook-secret') !== WEBHOOK_SECRET) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const incidentTicketId = getTicketIdFromPayload(req.body);

    if (!incidentTicketId) {
      return res.status(400).json({ error: 'Missing incident ticket id' });
    }

    const result = await syncIncidentJiraLinks(incidentTicketId);
    return res.json(result);
  } catch (error) {
    console.error('Webhook failed', error);
    return res.status(500).json({
      error: 'Webhook failed'
    });
  }
});

app.use((error, _req, res, next) => {
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  return next(error);
});

const server = app.listen(PORT, () => {
  console.log(`Zendesk Jira link sync webhook listening on port ${PORT}`);
});

server.on('error', (error) => {
  console.error(`Server failed to start: ${error.message}`);
  process.exit(1);
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(() => process.exit(0));
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
