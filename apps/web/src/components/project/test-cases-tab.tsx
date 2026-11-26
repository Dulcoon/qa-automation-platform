import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { ModalDialog, StatePanel, StatusTag } from '../ui';

interface TestCaseListItem {
  id: string;
  caseKey: string;
  source: string;
  currentApprovedVersionId: string | null;
  latestVersionId: string | null;
  isDeprecated: boolean;
  effectiveStatus: string;
  effectivePriority: string;
  effectiveCategory: string;
  latestVersion: {
    id: string;
    versionNumber: number;
    title: string;
    category: string;
    priority: string;
    status: string;
    roleProfileId: string | null;
    roleName: string | null;
    reviewComment: string | null;
  } | null;
  approvedVersion: {
    id: string;
    versionNumber: number;
    title: string;
  } | null;
}

interface KbOption {
  id: string;
  versionNumber: number;
  generatedAt: string;
}

interface BuilderStep {
  action: 'navigate' | 'click' | 'fill' | 'select_option' | 'check' | 'uncheck' | 'press' | 'hover' | 'wait_for_visible' | 'screenshot_checkpoint';
  targetKind: 'path' | 'css' | 'label' | 'placeholder' | 'role' | 'test_id' | 'text' | 'none';
  targetValue: string;
  targetRole: string;
  inputKind: 'none' | 'literal' | 'target_account' | 'fixture' | 'synthetic';
  inputValue: string;
  description: string;
}

interface BuilderAssertion {
  type: 'url_contains' | 'url_equals' | 'url_matches' | 'element_visible' | 'element_hidden' | 'text_contains' | 'text_equals' | 'api_response_status';
  targetKind: 'page_url' | 'css' | 'text' | 'role' | 'test_id' | 'api_request';
  targetValue: string;
  apiMethod: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  expectedValue: string;
  required: boolean;
  description: string;
}

interface CaseDetailResponse {
  testCase: {
    id: string;
    caseKey: string;
    currentApprovedVersionId: string | null;
    latestVersionId: string | null;
    isDeprecated: boolean;
  };
  versions: Array<{
    id: string;
    versionNumber: number;
    title: string;
    status: string;
    reviewComment: string | null;
    changeSummary: string | null;
    roleProfileId: string | null;
  }>;
  selectedVersion: {
    id: string;
    versionNumber: number;
    status: string;
    roleProfileId: string | null;
    reviewComment: string | null;
  } | null;
  dsl: Record<string, unknown> | null;
}

function dslToBuilderSteps(dsl: Record<string, unknown>): BuilderStep[] {
  const rawSteps = Array.isArray(dsl.steps) ? (dsl.steps as Array<Record<string, unknown>>) : [];
  if (rawSteps.length === 0) {
    return [
      {
        action: 'navigate',
        targetKind: 'path',
        targetValue: '/',
        targetRole: 'button',
        inputKind: 'none',
        inputValue: '',
        description: 'Buka halaman utama',
      },
    ];
  }
  return rawSteps.map((s) => {
    const t = (s.target ?? {}) as Record<string, unknown>;
    const inp = (s.input ?? {}) as Record<string, unknown>;
    const tKind = typeof t.kind === 'string' ? t.kind : 'none';
    const iKind = typeof inp.kind === 'string' ? inp.kind : 'none';
    return {
      action: (s.action as BuilderStep['action']) || 'navigate',
      targetKind: (['path', 'css', 'label', 'placeholder', 'role', 'test_id', 'text'].includes(tKind)
        ? tKind
        : 'none') as BuilderStep['targetKind'],
      targetValue: String(t.value ?? t.name ?? ''),
      targetRole: String(t.role ?? 'button'),
      inputKind: (['literal', 'target_account', 'fixture', 'synthetic'].includes(iKind)
        ? iKind
        : 'none') as BuilderStep['inputKind'],
      inputValue:
        iKind === 'target_account'
          ? String(inp.field ?? 'username')
          : iKind === 'fixture'
            ? String(inp.key ?? '')
            : iKind === 'synthetic'
              ? String(inp.prefix ?? 'qa')
              : String(inp.value ?? ''),
      description: String(s.description ?? ''),
    };
  });
}

function dslToBuilderAssertions(dsl: Record<string, unknown>): BuilderAssertion[] {
  const rawAssertions = Array.isArray(dsl.assertions)
    ? (dsl.assertions as Array<Record<string, unknown>>)
    : [];
  if (rawAssertions.length === 0) {
    return [
      {
        type: 'url_contains',
        targetKind: 'page_url',
        targetValue: '',
        apiMethod: 'GET',
        expectedValue: '/',
        required: true,
        description: 'URL memuat path yang diharapkan',
      },
    ];
  }
  return rawAssertions.map((a) => {
    const t = (a.target ?? {}) as Record<string, unknown>;
    const exp = (a.expected ?? {}) as Record<string, unknown>;
    const tKind = typeof t.kind === 'string' ? t.kind : 'page_url';
    return {
      type: (a.type as BuilderAssertion['type']) || 'url_contains',
      targetKind: (['page_url', 'css', 'text', 'role', 'test_id', 'api_request'].includes(tKind)
        ? tKind
        : 'page_url') as BuilderAssertion['targetKind'],
      targetValue: String(t.value ?? t.name ?? t.pathPattern ?? ''),
      apiMethod: (t.method as BuilderAssertion['apiMethod']) || 'GET',
      expectedValue: String(exp.value ?? exp.pattern ?? exp.statusCode ?? ''),
      required: a.required !== false,
      description: String(a.description ?? ''),
    };
  });
}

function buildDslPayload(input: {
  title: string;
  description: string;
  category: string;
  priority: string;
  roleName?: string;
  authState: 'logged_in' | 'logged_out';
  expectedSummary: string;
  steps: BuilderStep[];
  assertions: BuilderAssertion[];
}) {
  return {
    schemaVersion: '1.0' as const,
    title: input.title,
    description: input.description || undefined,
    category: input.category,
    priority: input.priority,
    ...(input.roleName ? { role: input.roleName } : {}),
    expectedSummary: input.expectedSummary || undefined,
    preconditions: [
      ...(input.roleName ? [{ type: 'role_profile', value: input.roleName }] : []),
      { type: 'authenticated_state', value: input.authState },
    ],
    steps: input.steps.map((s, idx) => {
      let target: Record<string, unknown> | undefined;
      if (s.targetKind !== 'none' && s.action !== 'screenshot_checkpoint') {
        if (s.targetKind === 'role') {
          target = { kind: 'role', role: s.targetRole || 'button', name: s.targetValue || 'Submit' };
        } else {
          target = { kind: s.targetKind, value: s.targetValue || '/' };
        }
      }
      let stepInput: Record<string, unknown> | undefined;
      if (s.inputKind === 'literal') {
        stepInput = { kind: 'literal', value: s.inputValue };
      } else if (s.inputKind === 'target_account') {
        stepInput = {
          kind: 'target_account',
          field: s.inputValue === 'password' ? 'password' : 'username',
        };
      } else if (s.inputKind === 'fixture') {
        stepInput = { kind: 'fixture', key: s.inputValue || 'default.key' };
      } else if (s.inputKind === 'synthetic') {
        stepInput = { kind: 'synthetic', prefix: s.inputValue || 'qa', format: 'text' };
      }

      return {
        sequence: idx + 1,
        action: s.action,
        ...(target ? { target } : {}),
        ...(stepInput ? { input: stepInput } : {}),
        safetyClass: 'read_only',
        timeoutMs: 12000,
        failurePolicy: 'abort_test',
        ...(s.description ? { description: s.description } : {}),
      };
    }),
    assertions: input.assertions.map((a, idx) => {
      let target: Record<string, unknown>;
      if (a.type === 'url_contains' || a.type === 'url_equals' || a.type === 'url_matches') {
        target = { kind: 'page_url' };
      } else if (a.type === 'api_response_status') {
        target = {
          kind: 'api_request',
          method: a.apiMethod,
          pathPattern: a.targetValue || '/api',
        };
      } else if (a.targetKind === 'role') {
        target = { kind: 'role', role: 'button', name: a.targetValue || 'Button' };
      } else {
        const kind = a.targetKind === 'page_url' || a.targetKind === 'api_request' ? 'css' : a.targetKind;
        target = { kind, value: a.targetValue || 'body' };
      }

      const expected =
        a.type === 'url_matches'
          ? { pattern: a.expectedValue || '/' }
          : a.type === 'api_response_status'
            ? { statusCode: Number(a.expectedValue) || 200 }
            : a.type === 'element_visible' || a.type === 'element_hidden'
              ? { value: true }
              : { value: a.expectedValue };

      return {
        sequence: idx + 1,
        type: a.type,
        target,
        expected,
        required: a.required,
        ...(a.description ? { description: a.description } : {}),
      };
    }),
  };
}

export function TestCasesTab({
  projectId,
  roles,
  preselectedKbId,
  onClearPreselectedKb,
  onError,
  onNotice,
  onRunStarted,
}: {
  projectId: string;
  roles: Array<{ id: string; name: string; roleType: string }>;
  preselectedKbId?: string;
  onClearPreselectedKb?: () => void;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  onRunStarted: (executionId: string) => void;
}) {
  const [cases, setCases] = useState<TestCaseListItem[]>([]);
  const [kbs, setKbs] = useState<KbOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');

  // Generate modal
  const [genModalOpen, setGenModalOpen] = useState(false);
  const [genKbId, setGenKbId] = useState('');
  const [genMode, setGenMode] = useState<'auto' | 'grounded_baseline' | 'ai'>('auto');
  const [genMaxCases, setGenMaxCases] = useState(12);
  const [generating, setGenerating] = useState(false);

  // Create / Detail & Edit Modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingCase, setEditingCase] = useState<CaseDetailResponse | null>(null);
  const [editorMode, setEditorMode] = useState<'visual' | 'json'>('visual');
  const [rawJsonText, setRawJsonText] = useState('');

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('functional');
  const [priority, setPriority] = useState('high');
  const [roleProfileId, setRoleProfileId] = useState('');
  const [authState, setAuthState] = useState<'logged_in' | 'logged_out'>('logged_out');
  const [expectedSummary, setExpectedSummary] = useState('');
  const [steps, setSteps] = useState<BuilderStep[]>([]);
  const [assertions, setAssertions] = useState<BuilderAssertion[]>([]);
  const [reviewCommentInput, setReviewCommentInput] = useState('');
  const [saving, setSaving] = useState(false);

  const loadCasesAndKbs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (priorityFilter !== 'all') params.set('priority', priorityFilter);

      const [casesRes, kbsRes] = await Promise.all([
        apiRequest<{ items: TestCaseListItem[] }>(
          `/api/v1/projects/${projectId}/test-cases?${params.toString()}`,
        ),
        apiRequest<{ items: KbOption[] }>(`/api/v1/projects/${projectId}/knowledge-bases`),
      ]);
      setCases(casesRes.items);
      setKbs(kbsRes.items);
      if (kbsRes.items[0] && !genKbId) {
        setGenKbId(kbsRes.items[0].id);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat daftar Test Cases.');
    } finally {
      setLoading(false);
    }
  }, [projectId, statusFilter, priorityFilter, genKbId, onError]);

  useEffect(() => {
    void loadCasesAndKbs();
  }, [loadCasesAndKbs]);

  useEffect(() => {
    if (preselectedKbId) {
      setGenKbId(preselectedKbId);
      setGenModalOpen(true);
      onClearPreselectedKb?.();
    }
  }, [preselectedKbId, onClearPreselectedKb]);

  async function handleGenerateCases(e: FormEvent) {
    e.preventDefault();
    setGenerating(true);
    try {
      const res = await apiRequest<{
        mode: string;
        generatedCount: number;
      }>(`/api/v1/projects/${projectId}/test-case-generations`, {
        method: 'POST',
        body: JSON.stringify({
          knowledgeBaseVersionId: genKbId || undefined,
          mode: genMode,
          maxCases: genMaxCases,
        }),
      });
      setGenModalOpen(false);
      onNotice(
        `Berhasil menghasilkan ${res.generatedCount} kandidat test case berstatus Draft (mode: ${res.mode}). Silakan tinjau dan Approve sebelum dieksekusi.`,
      );
      await loadCasesAndKbs();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menghasilkan test case.');
    } finally {
      setGenerating(false);
    }
  }

  function openNewManualModal() {
    setEditingCase(null);
    setEditorMode('visual');
    setTitle('');
    setDescription('');
    setCategory('functional');
    setPriority('high');
    const guest = roles.find((r) => r.roleType === 'guest') ?? roles[0];
    setRoleProfileId(guest?.id ?? '');
    setAuthState('logged_out');
    setExpectedSummary('');
    setSteps([
      {
        action: 'navigate',
        targetKind: 'path',
        targetValue: '/',
        targetRole: 'button',
        inputKind: 'none',
        inputValue: '',
        description: 'Buka halaman target',
      },
    ]);
    setAssertions([
      {
        type: 'url_contains',
        targetKind: 'page_url',
        targetValue: '',
        apiMethod: 'GET',
        expectedValue: '/',
        required: true,
        description: 'Halaman terbuka tanpa error',
      },
    ]);
    setReviewCommentInput('');
    setEditorOpen(true);
  }

  async function openCaseEditor(testCaseId: string, versionId?: string) {
    try {
      const qs = versionId ? `?versionId=${encodeURIComponent(versionId)}` : '';
      const detail = await apiRequest<CaseDetailResponse>(
        `/api/v1/test-cases/${testCaseId}${qs}`,
      );
      setEditingCase(detail);
      setEditorMode('visual');
      const dsl = detail.dsl ?? {};
      setRawJsonText(JSON.stringify(dsl, null, 2));
      setTitle(String(dsl.title ?? ''));
      setDescription(String(dsl.description ?? ''));
      setCategory(String(dsl.category ?? 'functional'));
      setPriority(String(dsl.priority ?? 'medium'));
      setRoleProfileId(detail.selectedVersion?.roleProfileId ?? '');
      const preconds = Array.isArray(dsl.preconditions)
        ? (dsl.preconditions as Array<{ type?: string; value?: string }>)
        : [];
      const isLoggedIn = preconds.some(
        (p) => p.type === 'authenticated_state' && p.value === 'logged_in',
      );
      setAuthState(isLoggedIn ? 'logged_in' : 'logged_out');
      setExpectedSummary(String(dsl.expectedSummary ?? ''));
      setSteps(dslToBuilderSteps(dsl));
      setAssertions(dslToBuilderAssertions(dsl));
      setReviewCommentInput(detail.selectedVersion?.reviewComment ?? '');
      setEditorOpen(true);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memuat detail test case.');
    }
  }

  function currentDslObject(): Record<string, unknown> {
    if (editorMode === 'json') {
      return JSON.parse(rawJsonText) as Record<string, unknown>;
    }
    const selectedRole = roles.find((r) => r.id === roleProfileId);
    return buildDslPayload({
      title,
      description,
      category,
      priority,
      roleName: selectedRole?.name,
      authState,
      expectedSummary,
      steps,
      assertions,
    });
  }

  async function handleSaveCase(asNewVersion = false) {
    setSaving(true);
    try {
      const dsl = currentDslObject();
      if (!editingCase) {
        await apiRequest(`/api/v1/projects/${projectId}/test-cases`, {
          method: 'POST',
          body: JSON.stringify({
            dsl,
            roleProfileId: roleProfileId || null,
          }),
        });
        onNotice('Test case manual berhasil dibuat dalam status Draft.');
        setEditorOpen(false);
      } else if (asNewVersion || editingCase.selectedVersion?.status === 'approved') {
        const res = await apiRequest<{ versionId: string; versionNumber: number }>(
          `/api/v1/test-cases/${editingCase.testCase.id}/versions`,
          {
            method: 'POST',
            body: JSON.stringify({
              dsl,
              roleProfileId: roleProfileId || null,
              changeSummary: 'Revisi langkah/assertion melalui UI',
            }),
          },
        );
        onNotice(`Versi baru v${res.versionNumber} dibuat sebagai Draft (versi Approved sebelumnya tetap aman).`);
        await openCaseEditor(editingCase.testCase.id, res.versionId);
      } else if (editingCase.selectedVersion) {
        await apiRequest(
          `/api/v1/test-cases/${editingCase.testCase.id}/versions/${editingCase.selectedVersion.id}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              dsl,
              roleProfileId: roleProfileId || null,
            }),
          },
        );
        onNotice(`Draft v${editingCase.selectedVersion.versionNumber} berhasil diperbarui.`);
        await openCaseEditor(editingCase.testCase.id, editingCase.selectedVersion.id);
      }
      await loadCasesAndKbs();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menyimpan test case.');
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickApprove(testCaseId: string, versionId?: string) {
    try {
      await apiRequest(`/api/v1/test-cases/${testCaseId}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          ...(versionId ? { versionId } : {}),
          comment: reviewCommentInput || undefined,
        }),
      });
      onNotice('Versi test case berhasil disetujui (Approved) dan siap dieksekusi.');
      if (editingCase && editingCase.testCase.id === testCaseId) {
        await openCaseEditor(testCaseId, versionId);
      }
      await loadCasesAndKbs();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menyetujui test case.');
    }
  }

  async function handleBulkApproveDrafts() {
    const drafts = cases.filter((c) => !c.currentApprovedVersionId && !c.isDeprecated);
    if (drafts.length === 0) return;
    try {
      for (const c of drafts) {
        await apiRequest(`/api/v1/test-cases/${c.id}/approve`, {
          method: 'POST',
          body: JSON.stringify({ comment: 'Batch approval oleh reviewer QA' }),
        });
      }
      onNotice(`${drafts.length} test case berhasil disetujui sekaligus.`);
      await loadCasesAndKbs();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal melakukan batch approval.');
    }
  }

  async function handleRejectVersion() {
    if (!editingCase?.selectedVersion) return;
    try {
      await apiRequest(`/api/v1/test-cases/${editingCase.testCase.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({
          versionId: editingCase.selectedVersion.id,
          comment: reviewCommentInput || 'Perlu penyesuaian locator/assertion.',
        }),
      });
      onNotice('Versi test case dikembalikan dengan status Rejected.');
      await openCaseEditor(editingCase.testCase.id, editingCase.selectedVersion.id);
      await loadCasesAndKbs();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menolak test case.');
    }
  }

  async function handleDeprecate(testCaseId: string) {
    try {
      await apiRequest(`/api/v1/test-cases/${testCaseId}/deprecate`, { method: 'POST' });
      onNotice('Test case ditandai Deprecated.');
      setEditorOpen(false);
      await loadCasesAndKbs();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menonaktifkan test case.');
    }
  }

  async function handleRunSingleCase(testCaseId: string, caseKey: string) {
    try {
      const res = await apiRequest<{ id: string }>(`/api/v1/projects/${projectId}/executions`, {
        method: 'POST',
        body: JSON.stringify({ runType: 'single', testCaseId }),
      });
      onNotice(`Eksekusi untuk ${caseKey} telah dijadwalkan.`);
      onRunStarted(res.id);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menjalankan test case.');
    }
  }

  const unapprovedCount = cases.filter((c) => !c.currentApprovedVersionId && !c.isDeprecated).length;

  if (loading) {
    return (
      <StatePanel
        kind="loading"
        title="Memuat daftar Test Cases"
        message="Mengambil versi, status approval, dan metadata skenario pengujian."
      />
    );
  }

  return (
    <div className="stack-lg">
      <section className="panel stack">
        <div className="between">
          <div>
            <h2>Manajemen Test Cases &amp; Approval Gate ({cases.length})</h2>
            <p className="muted" style={{ margin: 0 }}>
              Semua test case menggunakan Step DSL terstruktur (bukan eksekusi skrip bebas). Hanya
              versi yang telah disetujui (Approved) yang diizinkan berjalan di worker.
            </p>
          </div>
          <div className="row">
            {unapprovedCount > 0 && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void handleBulkApproveDrafts()}
              >
                Approve Semua Draft ({unapprovedCount})
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={openNewManualModal}>
              Buat Manual
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={kbs.length === 0}
              onClick={() => setGenModalOpen(true)}
            >
              Generate dari AKB
            </button>
          </div>
        </div>

        <div className="row">
          <label className="row">
            <span className="field-label">Filter Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ width: 'auto', minWidth: 160 }}
            >
              <option value="all">Semua Status</option>
              <option value="approved">Approved</option>
              <option value="draft">Draft</option>
              <option value="in_review">In Review</option>
              <option value="rejected">Rejected</option>
            </select>
          </label>
          <label className="row">
            <span className="field-label">Prioritas:</span>
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              style={{ width: 'auto', minWidth: 150 }}
            >
              <option value="all">Semua Prioritas</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>
          </label>
        </div>

        {cases.length === 0 ? (
          <StatePanel
            kind="empty"
            title="Belum ada Test Case sesuai filter"
            message={
              kbs.length === 0
                ? 'Jalankan Discovery pada tab Discovery & AKB untuk memetakan aplikasi, atau buat Test Case manual.'
                : 'Klik Generate dari AKB untuk membuat skenario uji otomatis dari hasil penjelajahan halaman aplikasi.'
            }
          />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kode</th>
                  <th>Judul &amp; Kategori</th>
                  <th>Prioritas</th>
                  <th>Role</th>
                  <th>Status Versi</th>
                  <th>Tindakan</th>
                </tr>
              </thead>
              <tbody>
                {cases.map((tc) => (
                  <tr key={tc.id}>
                    <td>
                      <span className="mono">{tc.caseKey}</span>
                      <div className="muted">{tc.source}</div>
                    </td>
                    <td>
                      <strong>{tc.latestVersion?.title ?? tc.caseKey}</strong>
                      <div className="muted">Kategori: {tc.effectiveCategory}</div>
                    </td>
                    <td>
                      <StatusTag
                        tone={
                          tc.effectivePriority === 'critical'
                            ? 'err'
                            : tc.effectivePriority === 'high'
                              ? 'warn'
                              : 'neutral'
                        }
                      >
                        {tc.effectivePriority}
                      </StatusTag>
                    </td>
                    <td>{tc.latestVersion?.roleName ?? 'Guest'}</td>
                    <td>
                      <div className="stack-sm" style={{ gap: 4 }}>
                        <StatusTag tone={tc.currentApprovedVersionId ? 'ok' : 'warn'}>
                          {tc.approvedVersion
                            ? `Approved (v${tc.approvedVersion.versionNumber})`
                            : `${tc.effectiveStatus} (v${tc.latestVersion?.versionNumber ?? 1})`}
                        </StatusTag>
                        {tc.approvedVersion &&
                          tc.latestVersion &&
                          tc.latestVersion.id !== tc.approvedVersion.id && (
                            <span className="muted">
                              Ada revisi v{tc.latestVersion.versionNumber} ({tc.latestVersion.status})
                            </span>
                          )}
                      </div>
                    </td>
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void openCaseEditor(tc.id)}
                        >
                          Detail &amp; Edit
                        </button>
                        {(!tc.currentApprovedVersionId ||
                          (tc.latestVersion && tc.latestVersion.id !== tc.currentApprovedVersionId)) && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => void handleQuickApprove(tc.id, tc.latestVersion?.id)}
                            >
                              Approve v{tc.latestVersion?.versionNumber ?? 1}
                            </button>
                          )}
                        {tc.currentApprovedVersionId && (
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={() => void handleRunSingleCase(tc.id, tc.caseKey)}
                          >
                            Jalankan
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ModalDialog
        open={genModalOpen}
        title="Generate Test Cases dari AKB"
        description="Hasilkan kandidat skenario pengujian terstruktur dari rute, form, login, dan batas hak akses pada Application Knowledge Base."
        onClose={() => setGenModalOpen(false)}
      >
        <form onSubmit={handleGenerateCases} className="stack">
          <label className="field">
            <span className="field-label">Sumber Application Knowledge Base</span>
            <select value={genKbId} onChange={(e) => setGenKbId(e.target.value)} required>
              {kbs.map((kb) => (
                <option key={kb.id} value={kb.id}>
                  AKB v{kb.versionNumber} ({new Date(kb.generatedAt).toLocaleString('id-ID')})
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field-label">Metode Generasi</span>
            <select
              value={genMode}
              onChange={(e) => setGenMode(e.target.value as 'auto' | 'grounded_baseline' | 'ai')}
            >
              <option value="auto">
                Otomatis (Gunakan AI BYOK bila terikat, atau Grounded Baseline AKB)
              </option>
              <option value="grounded_baseline">
                Grounded Baseline Deterministik (Tanpa kuota API AI eksternal)
              </option>
              <option value="ai">Wajib Model AI BYOK (Sesuai binding test_generation)</option>
            </select>
          </label>

          <label className="field">
            <span className="field-label">Jumlah Maksimal Test Cases</span>
            <input
              type="number"
              min={1}
              max={40}
              value={genMaxCases}
              onChange={(e) => setGenMaxCases(Number(e.target.value) || 12)}
            />
          </label>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setGenModalOpen(false)}
            >
              Batal
            </button>
            <button type="submit" className="btn btn-primary" disabled={generating}>
              {generating ? 'Menyusun Test Cases...' : 'Generate Draft Cases'}
            </button>
          </div>
        </form>
      </ModalDialog>

      <ModalDialog
        open={editorOpen}
        wide
        title={
          editingCase
            ? `${editingCase.testCase.caseKey} - v${editingCase.selectedVersion?.versionNumber ?? 1} (${editingCase.selectedVersion?.status ?? 'draft'})`
            : 'Buat Test Case Manual (Step DSL v1)'
        }
        description="Susun langkah navigasi/interaksi dan assertion secara terstruktur atau dalam format JSON DSL."
        onClose={() => setEditorOpen(false)}
      >
        <div className="stack">
          {editingCase && (
            <div className="between panel-inset">
              <div className="row">
                <span className="field-label">Pilih Versi:</span>
                <select
                  value={editingCase.selectedVersion?.id ?? ''}
                  onChange={(e) => void openCaseEditor(editingCase.testCase.id, e.target.value)}
                  style={{ width: 'auto', minWidth: 180 }}
                >
                  {editingCase.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} - {v.status}
                    </option>
                  ))}
                </select>
              </div>
              <div className="row">
                <button
                  type="button"
                  className={editorMode === 'visual' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                  onClick={() => {
                    if (editorMode === 'json') {
                      try {
                        const parsed = JSON.parse(rawJsonText) as Record<string, unknown>;
                        setTitle(String(parsed.title ?? title));
                        setSteps(dslToBuilderSteps(parsed));
                        setAssertions(dslToBuilderAssertions(parsed));
                        setEditorMode('visual');
                      } catch {
                        onError('Format JSON belum valid.');
                      }
                    }
                  }}
                >
                  Visual Builder
                </button>
                <button
                  type="button"
                  className={editorMode === 'json' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                  onClick={() => {
                    if (editorMode === 'visual') {
                      setRawJsonText(JSON.stringify(currentDslObject(), null, 2));
                    }
                    setEditorMode('json');
                  }}
                >
                  JSON DSL
                </button>
              </div>
            </div>
          )}

          {editorMode === 'json' ? (
            <label className="field">
              <span className="field-label">TestCaseDslV1 JSON</span>
              <textarea
                rows={16}
                value={rawJsonText}
                onChange={(e) => setRawJsonText(e.target.value)}
                style={{ fontFamily: 'IBM Plex Mono, monospace', fontSize: '0.82rem' }}
              />
            </label>
          ) : (
            <div className="stack">
              <label className="field">
                <span className="field-label">Judul Pengujian</span>
                <input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Verifikasi akses dashboard untuk Admin"
                />
              </label>

              <div className="builder-grid">
                <label className="field">
                  <span className="field-label">Kategori</span>
                  <select value={category} onChange={(e) => setCategory(e.target.value)}>
                    <option value="functional">functional</option>
                    <option value="authentication">authentication</option>
                    <option value="authorization">authorization</option>
                    <option value="navigation">navigation</option>
                    <option value="validation">validation</option>
                    <option value="negative">negative</option>
                    <option value="crud">crud</option>
                    <option value="search_filter">search_filter</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Prioritas</span>
                  <select value={priority} onChange={(e) => setPriority(e.target.value)}>
                    <option value="critical">critical</option>
                    <option value="high">high</option>
                    <option value="medium">medium</option>
                    <option value="low">low</option>
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Role Profile</span>
                  <select value={roleProfileId} onChange={(e) => setRoleProfileId(e.target.value)}>
                    <option value="">(Tanpa role spesifik / Guest)</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.roleType})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Prasyarat Sesi Awal</span>
                  <select
                    value={authState}
                    onChange={(e) => setAuthState(e.target.value as 'logged_in' | 'logged_out')}
                  >
                    <option value="logged_out">logged_out (Mulai tanpa sesi login)</option>
                    <option value="logged_in">logged_in (Login otomatis akun role)</option>
                  </select>
                </label>
              </div>

              <label className="field">
                <span className="field-label">Deskripsi / Ekspektasi Ringkas</span>
                <input
                  value={expectedSummary}
                  onChange={(e) => setExpectedSummary(e.target.value)}
                  placeholder="Halaman berhasil dimuat dan komponen utama tampil"
                />
              </label>

              <div className="stack-sm">
                <div className="between">
                  <h3>Langkah Pengujian ({steps.length})</h3>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      setSteps((prev) => [
                        ...prev,
                        {
                          action: 'click',
                          targetKind: 'css',
                          targetValue: 'button[type="submit"]',
                          targetRole: 'button',
                          inputKind: 'none',
                          inputValue: '',
                          description: '',
                        },
                      ])
                    }
                  >
                    Tambah Langkah
                  </button>
                </div>

                {steps.map((st, idx) => (
                  <div key={idx} className="panel-inset stack-sm">
                    <div className="between">
                      <strong>Langkah #{idx + 1}</strong>
                      {steps.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                    <div className="builder-grid">
                      <label className="field">
                        <span className="field-label">Aksi</span>
                        <select
                          value={st.action}
                          onChange={(e) => {
                            const action = e.target.value as BuilderStep['action'];
                            setSteps((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                    ...item,
                                    action,
                                    targetKind: action === 'navigate' ? 'path' : item.targetKind,
                                  }
                                  : item,
                              ),
                            );
                          }}
                        >
                          <option value="navigate">navigate</option>
                          <option value="click">click</option>
                          <option value="fill">fill</option>
                          <option value="select_option">select_option</option>
                          <option value="wait_for_visible">wait_for_visible</option>
                          <option value="screenshot_checkpoint">screenshot_checkpoint</option>
                        </select>
                      </label>

                      {st.action !== 'screenshot_checkpoint' && (
                        <>
                          <label className="field">
                            <span className="field-label">Tipe Target</span>
                            <select
                              value={st.targetKind}
                              onChange={(e) =>
                                setSteps((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? { ...item, targetKind: e.target.value as BuilderStep['targetKind'] }
                                      : item,
                                  ),
                                )
                              }
                            >
                              <option value="path">path (/route)</option>
                              <option value="css">css selector</option>
                              <option value="label">label</option>
                              <option value="placeholder">placeholder</option>
                              <option value="role">aria role + name</option>
                              <option value="test_id">data-testid</option>
                              <option value="text">visible text</option>
                            </select>
                          </label>
                          <label className="field">
                            <span className="field-label">Nilai Target / Path</span>
                            <input
                              value={st.targetValue}
                              onChange={(e) =>
                                setSteps((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, targetValue: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder="/dashboard atau input[name=email]"
                            />
                          </label>
                        </>
                      )}

                      {(st.action === 'fill' || st.action === 'select_option') && (
                        <>
                          <label className="field">
                            <span className="field-label">Sumber Input</span>
                            <select
                              value={st.inputKind}
                              onChange={(e) =>
                                setSteps((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? { ...item, inputKind: e.target.value as BuilderStep['inputKind'] }
                                      : item,
                                  ),
                                )
                              }
                            >
                              <option value="literal">literal (teks langsung)</option>
                              <option value="target_account">target_account (username/password)</option>
                              <option value="fixture">fixture key</option>
                              <option value="synthetic">synthetic (unik per run)</option>
                            </select>
                          </label>
                          <label className="field">
                            <span className="field-label">Nilai Input / Key</span>
                            <input
                              value={st.inputValue}
                              onChange={(e) =>
                                setSteps((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, inputValue: e.target.value } : item,
                                  ),
                                )
                              }
                              placeholder={
                                st.inputKind === 'target_account' ? 'username atau password' : 'Nilai'
                              }
                            />
                          </label>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="stack-sm">
                <div className="between">
                  <h3>Assertions / Verifikasi ({assertions.length})</h3>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      setAssertions((prev) => [
                        ...prev,
                        {
                          type: 'text_contains',
                          targetKind: 'css',
                          targetValue: 'body',
                          apiMethod: 'GET',
                          expectedValue: '',
                          required: true,
                          description: '',
                        },
                      ])
                    }
                  >
                    Tambah Assertion
                  </button>
                </div>

                {assertions.map((asrt, idx) => (
                  <div key={idx} className="panel-inset builder-grid">
                    <label className="field">
                      <span className="field-label">Tipe Assertion</span>
                      <select
                        value={asrt.type}
                        onChange={(e) =>
                          setAssertions((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, type: e.target.value as BuilderAssertion['type'] }
                                : item,
                            ),
                          )
                        }
                      >
                        <option value="url_contains">url_contains</option>
                        <option value="url_equals">url_equals</option>
                        <option value="url_matches">url_matches (regex)</option>
                        <option value="text_contains">text_contains</option>
                        <option value="text_equals">text_equals</option>
                        <option value="element_visible">element_visible</option>
                        <option value="element_hidden">element_hidden</option>
                        <option value="api_response_status">api_response_status</option>
                      </select>
                    </label>

                    {!['url_contains', 'url_equals', 'url_matches'].includes(asrt.type) && (
                      <label className="field">
                        <span className="field-label">Target CSS / Path API</span>
                        <input
                          value={asrt.targetValue}
                          onChange={(e) =>
                            setAssertions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, targetValue: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder="h1, body, atau /api/items"
                        />
                      </label>
                    )}

                    {!['element_visible', 'element_hidden'].includes(asrt.type) && (
                      <label className="field">
                        <span className="field-label">Nilai Ekspektasi</span>
                        <input
                          value={asrt.expectedValue}
                          onChange={(e) =>
                            setAssertions((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, expectedValue: e.target.value } : item,
                              ),
                            )
                          }
                          placeholder="/dashboard, teks judul, atau 200"
                        />
                      </label>
                    )}

                    {assertions.length > 1 && (
                      <div className="field" style={{ justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => setAssertions((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          Hapus Assertion
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {editingCase && (
            <label className="field">
              <span className="field-label">Catatan Review / Approval (opsional)</span>
              <input
                value={reviewCommentInput}
                onChange={(e) => setReviewCommentInput(e.target.value)}
                placeholder="Catatan verifikasi oleh QA Engineer"
              />
            </label>
          )}

          <div className="between" style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }}>
            <div className="row">
              {editingCase && (
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={() => void handleDeprecate(editingCase.testCase.id)}
                >
                  Deprecate Case
                </button>
              )}
              {editingCase?.selectedVersion &&
                editingCase.selectedVersion.status !== 'approved' && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleRejectVersion()}
                  >
                    Reject
                  </button>
                )}
            </div>

            <div className="row">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setEditorOpen(false)}
              >
                Tutup
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={saving}
                onClick={() => void handleSaveCase(false)}
              >
                {editingCase?.selectedVersion?.status === 'approved'
                  ? 'Simpan sebagai Versi Baru'
                  : 'Simpan Draft'}
              </button>
              {editingCase?.selectedVersion &&
                editingCase.selectedVersion.status !== 'approved' && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() =>
                      void handleQuickApprove(
                        editingCase.testCase.id,
                        editingCase.selectedVersion!.id,
                      )
                    }
                  >
                    Setujui (Approve) v{editingCase.selectedVersion.versionNumber}
                  </button>
                )}
            </div>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}

