const base = process.env.PR_FACTORY_URL || 'http://localhost:3000';

const response = await fetch(`${base}/api/runs`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ demo: true }),
});

if (!response.ok) {
  const text = await response.text();
  console.error(`Failed to start demo run: ${response.status} ${text}`);
  process.exit(1);
}

const body = await response.json();
console.log(JSON.stringify(body, null, 2));
console.log(`Watch ${base}/#${body.run.id}`);
