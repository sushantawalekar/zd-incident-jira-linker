# Zendesk Jira Incident Linker

Small Node.js webhook service that copies Jira issue links from a Zendesk Problem ticket to a related Incident ticket.

Zendesk Problem and Incident tickets are useful when many customers report the same root cause, but Jira links attached to the Problem ticket are not automatically inherited by the Incident tickets. This service fills that gap.

## What It Does

When Zendesk sends an Incident ticket ID to the webhook, the service:

1. Fetches the Incident ticket.
2. Reads the Incident ticket's `problem_id`.
3. Fetches Jira issues linked to the Problem ticket.
4. Fetches Jira issues already linked to the Incident ticket.
5. Creates only the missing Jira links.
6. Adds the `auto-linked` tag when at least one Jira link is created.

## Requirements

- Node.js 22 or newer
- Zendesk API token
- Zendesk Jira integration ID
- A public HTTPS URL for Zendesk to call

## Setup

Install dependencies:

```sh
npm install
```

Create `.env` from the example:

```sh
cp .env.example .env
```

Configure the values:

```text
PORT=3001
WEBHOOK_SECRET=your-shared-secret

ZENDESK_SUBDOMAIN=your-subdomain
ZENDESK_EMAIL=admin@example.com
ZENDESK_API_TOKEN=your-zendesk-api-token
JIRA_INTEGRATION_ID=your-jira-integration-id
AUTO_LINKED_TAG=auto-linked
```

Start the service:

```sh
npm start
```

Health check:

```sh
curl http://localhost:3001/health
```

Expected response:

```json
{
  "ok": true
}
```

## Test With Cloudflare Tunnel

Keep the service running in one terminal:

```sh
npm start
```

Open another terminal and start a temporary public tunnel:

```sh
npm run tunnel
```

Cloudflare will print a public URL similar to:

```text
https://example.trycloudflare.com
```

Your Zendesk webhook endpoint will be:

```text
https://example.trycloudflare.com/webhooks/zendesk/incident-jira-links
```

You can test the tunnel before configuring Zendesk:

```sh
curl https://example.trycloudflare.com/health
```

## Zendesk Webhook

Create a Zendesk webhook named:

```text
Auto-link Jira issues to Incident tickets
```

Use:

```text
Method: POST
Request format: JSON
Endpoint: https://your-service-url/webhooks/zendesk/incident-jira-links
```

Add this header if `WEBHOOK_SECRET` is set:

```text
x-webhook-secret: your-shared-secret
```

Payload:

```json
{
  "ticket_id": "{{ticket.id}}"
}
```

## Zendesk Trigger

Create a trigger named:

```text
Auto-link Jira issue when Incident is linked to Problem
```

The exact conditions depend on your Zendesk setup, but the trigger should run when:

```text
Ticket is updated
Ticket is an Incident
Ticket tags does not contain "auto-linked"
```

Action:

```text
Notify active webhook
```

Select the webhook created above and send the JSON payload.

## Webhook Response

Example success response:

```json
{
  "success": true,
  "incidentTicketId": 123,
  "problemTicketId": 456,
  "createdCount": 1,
  "tagAdded": "auto-linked",
  "totalProblemIssues": 1,
  "results": [
    {
      "created": true,
      "issueId": "10001",
      "issueKey": "PROJ-123"
    }
  ]
}
```

If all Jira issues are already linked, `createdCount` will be `0` and no tag is added.

## Notes

- Keep `WEBHOOK_SECRET` enabled for any public endpoint.
- Temporary Cloudflare Tunnel URLs are intended for testing.
- For production, deploy the service to a stable host or use a named Cloudflare Tunnel.
