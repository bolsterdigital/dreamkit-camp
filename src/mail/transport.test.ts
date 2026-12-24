import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MailNotAccepted, temTransport } from './transport.ts';

const config = {
  secretKey: 'example',
  projectId: 'test-project',
  region: 'fr-par',
  from: { email: 'camp@example.org', name: 'Camp' },
  replyTo: '',
};

const message = {
  to: { email: 'deel@example.org', name: 'Deelnemer' },
  subject: 'Een\nherinnering',
  text: 'Tekst',
  html: '<p>Tekst</p>',
  headers: {},
};

test('TEM identifies a refused POST and a connection failure before sending', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    return Response.json({ message: 'Proeffout' }, { status: 429 });
  });
  const transport = temTransport(config);
  await assert.rejects(transport.send(message), MailNotAccepted);
  mock.mock.mockImplementation(async () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error(), { code: 'ECONNREFUSED' }),
    });
  });
  await assert.rejects(transport.send(message), MailNotAccepted);
  mock.mock.mockImplementation(async () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error(), { code: 'ECONNRESET' }),
    });
  });
  await assert.rejects(transport.send(message), (error) => !(error instanceof MailNotAccepted));
  mock.mock.mockImplementation(async () => Response.json({}, { status: 502 }));
  await assert.rejects(transport.send(message), (error) => !(error instanceof MailNotAccepted));
  mock.mock.mockImplementation(async () => Response.json({ emails: [] }));
  await assert.rejects(transport.send(message), /bericht-ID ontbreekt/);
});

test('TEM paginates lookup with the original envelope and rejects misleading matches', async (t) => {
  const since = new Date('2026-12-04T06:59:30.000Z');
  const until = new Date('2026-12-04T07:00:40.000Z');
  const accepted = {
    id: 'tem-1',
    project_id: config.projectId,
    mail_from: config.from.email,
    mail_rcpt: message.to.email,
    subject: 'Een herinnering',
    created_at: '2026-12-04T07:00:01.000Z',
    status: 'new',
  };
  const mock = t.mock.method(globalThis, 'fetch', async (input: URL) => {
    const params = input.searchParams;
    assert.equal(params.get('project_id'), config.projectId);
    assert.equal(params.get('mail_from'), config.from.email);
    assert.equal(params.get('mail_rcpt'), message.to.email);
    assert.equal(params.get('subject'), 'Een herinnering');
    assert.equal(params.get('since'), since.toISOString());
    assert.equal(params.get('until'), until.toISOString());
    const emails =
      params.get('page') === '1'
        ? [
            { ...accepted, id: 'other-address', mail_rcpt: 'ander@example.org' },
            { ...accepted, id: 'other-subject', subject: 'Verder' },
            { ...accepted, id: 'different-day', created_at: '2026-12-05T07:00:01.000Z' },
          ]
        : [accepted];
    return Response.json({ total_count: 101, emails });
  });
  assert.deepEqual(
    await temTransport(config).findAccepted!({
      email: message.to.email,
      subject: message.subject,
      since,
      until,
    }),
    { id: 'tem-1', createdAt: accepted.created_at },
  );
  assert.equal(mock.mock.callCount(), 2);
});
