export const WORKFLOW_CONFIG = Object.freeze({
  owner: "ttterence927",
  repo: "cbbc-github-actions",
  workflow: "cbbc-prediction.yml",
  ref: "master",
});

export const WORKFLOW_URL =
  `https://github.com/${WORKFLOW_CONFIG.owner}/${WORKFLOW_CONFIG.repo}/actions/workflows/${WORKFLOW_CONFIG.workflow}`;

function githubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function readErrorMessage(response) {
  try {
    const body = await response.json();
    if (body && typeof body.message === "string" && body.message.trim()) {
      return body.message.trim();
    }
  } catch {
    // Ignore non-JSON error responses
  }
  return `GitHub API HTTP ${response.status}`;
}

export async function dispatchWorkflow({
  token,
  owner = WORKFLOW_CONFIG.owner,
  repo = WORKFLOW_CONFIG.repo,
  workflow = WORKFLOW_CONFIG.workflow,
  ref = WORKFLOW_CONFIG.ref,
  fetchImpl = fetch,
} = {}) {
  const cleanToken = typeof token === "string" ? token.trim() : "";
  if (!cleanToken) {
    throw new Error("GitHub token is required to trigger workflow_dispatch");
  }
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: githubHeaders(cleanToken),
    body: JSON.stringify({ ref }),
  });
  if (!response.ok) {
    const error = new Error(await readErrorMessage(response));
    error.status = response.status;
    throw error;
  }
  return { ok: true, owner, repo, workflow, ref };
}

export async function fetchLatestWorkflowRun({
  token,
  owner = WORKFLOW_CONFIG.owner,
  repo = WORKFLOW_CONFIG.repo,
  workflow = WORKFLOW_CONFIG.workflow,
  ref = WORKFLOW_CONFIG.ref,
  fetchImpl = fetch,
} = {}) {
  const cleanToken = typeof token === "string" ? token.trim() : "";
  if (!cleanToken) return null;
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflow)}/runs?branch=${encodeURIComponent(ref)}&event=workflow_dispatch&per_page=1`;
  const response = await fetchImpl(url, {
    method: "GET",
    headers: githubHeaders(cleanToken),
  });
  if (!response.ok) {
    const error = new Error(await readErrorMessage(response));
    error.status = response.status;
    throw error;
  }
  const data = await response.json();
  return Array.isArray(data?.workflow_runs) && data.workflow_runs.length > 0
    ? data.workflow_runs[0]
    : null;
}
