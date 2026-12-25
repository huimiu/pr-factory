import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeftIcon, LockKeyholeIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import type {
  AgentNodeSettings,
  ReasoningEffort,
  WorkflowModel,
  WorkflowSettings,
  WorkflowSettingsResponse,
} from '@/lib/types';

const MODEL_NODES = [
  { key: 'watchComments', label: 'Comment scope check', description: 'Decides whether a PR comment needs to be addressed.' },
  { key: 'implement', label: 'Implement fixes', description: 'Applies in-scope comment fixes when implementation is on.' },
] as const;

const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

const fieldClass = 'min-h-10 w-full min-w-0 rounded-lg border border-input bg-input/30 px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50';
const actionClass = 'cursor-pointer motion-reduce:transition-none';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Request failed.';
}

function NodeSwitch({ id, label, description, checked, onChange }: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-16 cursor-pointer items-center justify-between gap-4 py-3">
      <span className="flex flex-col gap-1">
        <span className="text-sm font-medium">{label}</span>
        <span id={`${id}-description`} className="text-sm text-muted-foreground">{description}</span>
      </span>
      <span className="relative shrink-0">
        <input
          type="checkbox"
          role="switch"
          aria-label={label}
          aria-describedby={`${id}-description`}
          className="peer sr-only"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span
          aria-hidden="true"
          className="block h-6 w-10 rounded-full border border-input bg-muted after:absolute after:top-1 after:left-1 after:size-4 after:rounded-full after:bg-muted-foreground motion-safe:after:transition-transform peer-checked:bg-primary peer-checked:after:translate-x-4 peer-checked:after:bg-primary-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-card peer-disabled:opacity-50"
        />
      </span>
    </label>
  );
}

function supportedEfforts(node: AgentNodeSettings, models: WorkflowModel[], fallback: ReasoningEffort[]) {
  return models.find((model) => model.id === node.model.trim())?.reasoningEfforts ?? fallback;
}

export function WorkflowSettingsPage() {
  const [saved, setSaved] = useState<WorkflowSettingsResponse | null>(null);
  const [draft, setDraft] = useState<WorkflowSettings | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [didSave, setDidSave] = useState(false);
  const [models, setModels] = useState<WorkflowModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelMessage, setModelMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    requestJson<WorkflowSettingsResponse>('/api/workflow-settings', { signal: controller.signal })
      .then((body) => {
        setSaved(body);
        setDraft(body.settings);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(error));
      });
    return () => controller.abort();
  }, [loadAttempt]);

  function edit(settings: WorkflowSettings) {
    setDraft(settings);
    setSaveError('');
    setDidSave(false);
  }

  async function loadModels() {
    setLoadingModels(true);
    setModelMessage('');
    try {
      const body = await requestJson<{ models: WorkflowModel[] }>('/api/workflow-models');
      setModels(body.models);
      setModelMessage(body.models.length
        ? `${body.models.length} model${body.models.length === 1 ? '' : 's'} available in the model fields.`
        : 'No models were listed. You can still enter a model ID.');
    } catch (error) {
      setModelMessage(`${errorMessage(error)} You can still enter a model ID.`);
    } finally {
      setLoadingModels(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving) return;
    setSaving(true);
    setSaveError('');
    try {
      const body = await requestJson<WorkflowSettingsResponse>('/api/workflow-settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      setSaved(body);
      setDraft(body.settings);
      setDidSave(true);
    } catch (error) {
      setSaveError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved?.settings ?? null);
  const unsupportedModelEffort = saved && draft && MODEL_NODES.some(({ key }) => {
    const node = draft[key];
    const previous = saved.settings[key];
    const edited = node.model.trim() !== previous.model || node.reasoningEffort !== previous.reasoningEffort;
    const enabling = node.enabled && !previous.enabled;
    return (edited || enabling) && node.reasoningEffort !== null
      && !supportedEfforts(node, models, saved.reasoningEfforts).includes(node.reasoningEffort);
  });

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-3xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col items-start gap-3">
        <a href="/" className={buttonVariants({ variant: 'outline', className: actionClass })}>
          <ArrowLeftIcon aria-hidden="true" />
          Back to runs
        </a>
        <h1 className="font-heading text-3xl font-medium">Workflow settings</h1>
        <p className="text-muted-foreground">
          Settings apply to new demo runs and comment rounds. Work already in progress keeps its settings.
        </p>
      </header>
      {loadError ? (
        <div className="flex flex-col items-start gap-3">
          <Alert variant="destructive">
            <AlertTitle>Could not load workflow settings</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
          <Button className={actionClass} variant="outline" onClick={() => { setLoadError(''); setLoadAttempt(loadAttempt + 1); }}>
            Retry
          </Button>
        </div>
      ) : saved && draft ? (
        <form onSubmit={save} aria-busy={saving}>
          <fieldset disabled={saving} className="flex min-w-0 flex-col gap-5">
            <Card>
              <CardHeader>
                <CardTitle>Workflow nodes</CardTitle>
                <CardDescription>Enable the optional steps you want to run.</CardDescription>
              </CardHeader>
              <CardContent className="divide-y">
                <NodeSwitch
                  id="implementation"
                  label="Implementation"
                  description="Run the demo implementation step and apply in-scope PR fixes. When off, those comments wait for a person instead."
                  checked={draft.implement.enabled}
                  onChange={(enabled) => edit({ ...draft, implement: { ...draft.implement, enabled } })}
                />
                <NodeSwitch
                  id="code-review"
                  label="Code review"
                  description="Simulate a review in demo runs. This does not post reviews on GitHub."
                  checked={draft.review}
                  onChange={(review) => edit({ ...draft, review })}
                />
                <NodeSwitch
                  id="watch-comments"
                  label="Watch PR comments"
                  description="Handle comments on watched PRs. Pausing this does not stop PR lifecycle events or failed checks."
                  checked={draft.watchComments.enabled}
                  onChange={(enabled) => edit({ ...draft, watchComments: { ...draft.watchComments, enabled } })}
                />
                <div className="flex items-center justify-between gap-3 py-3">
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-medium">Human approval</p>
                    <p className="text-sm text-muted-foreground">Required to finish a demo. The factory never merges PRs.</p>
                  </div>
                  <Badge variant="outline"><LockKeyholeIcon aria-hidden="true" /> Always on</Badge>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Copilot models</CardTitle>
                <CardDescription>Choose a model and reasoning effort for each Copilot node. Demo runs do not use models.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col items-start gap-4">
                <Button className={actionClass} type="button" variant="outline" onClick={loadModels} disabled={loadingModels}>
                  {loadingModels ? <Spinner className="motion-reduce:animate-none" data-icon="inline-start" /> : null}
                  Load available models
                </Button>
                {modelMessage ? <p role="status" className="text-sm text-muted-foreground">{modelMessage}</p> : null}
                <datalist id="copilot-models">
                  {models.map(({ id, name }) => <option key={id} value={id} label={name} />)}
                </datalist>
                {MODEL_NODES.map(({ key, label, description }) => {
                  const node = draft[key];
                  const efforts = supportedEfforts(node, models, saved.reasoningEfforts);
                  const unsupported = node.reasoningEffort !== null && !efforts.includes(node.reasoningEffort);
                  return (
                    <fieldset key={key} className="w-full min-w-0 rounded-lg border px-3 pb-3">
                      <legend className="px-1 text-sm font-medium">{label}</legend>
                      <p className="pb-3 text-sm text-muted-foreground">{description}</p>
                      <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
                        <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                          Model name
                          <input
                            className={fieldClass}
                            list="copilot-models"
                            value={node.model}
                            onChange={(event) => edit({ ...draft, [key]: { ...node, model: event.target.value } })}
                            required
                            maxLength={128}
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
                          Reasoning effort
                          <select
                            className={`${fieldClass} cursor-pointer`}
                            value={node.reasoningEffort ?? ''}
                            aria-invalid={unsupported}
                            aria-describedby={unsupported ? `${key}-effort-error` : undefined}
                            onChange={(event) => edit({
                              ...draft,
                              [key]: { ...node, reasoningEffort: efforts.find((effort) => effort === event.target.value) ?? null },
                            })}
                          >
                            <option value="">Model default</option>
                            {unsupported ? <option value={node.reasoningEffort ?? ''} disabled>{node.reasoningEffort} (unsupported)</option> : null}
                            {efforts.map((effort) => <option key={effort} value={effort}>{EFFORT_LABELS[effort]}</option>)}
                          </select>
                        </label>
                      </div>
                      {unsupported ? (
                        <p id={`${key}-effort-error`} className="mt-2 text-sm text-destructive">
                          Choose a supported effort or model default.
                        </p>
                      ) : null}
                    </fieldset>
                  );
                })}
              </CardContent>
            </Card>
            {saveError ? (
              <Alert variant="destructive">
                <AlertTitle>Could not save workflow settings</AlertTitle>
                <AlertDescription>{saveError}</AlertDescription>
              </Alert>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p role="status" className="text-sm text-muted-foreground">
                {dirty ? 'Unsaved changes' : didSave ? 'Settings saved' : 'No unsaved changes'}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button className={actionClass} type="button" variant="outline" onClick={() => edit(saved.settings)} disabled={!dirty}>
                  Discard changes
                </Button>
                <Button className={actionClass} type="submit" disabled={!dirty || saving || !!unsupportedModelEffort}>
                  {saving ? <Spinner className="motion-reduce:animate-none" data-icon="inline-start" /> : null}
                  Save settings
                </Button>
              </div>
            </div>
          </fieldset>
        </form>
      ) : (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="motion-reduce:animate-none" /> Loading workflow settings...
        </p>
      )}
    </main>
  );
}
