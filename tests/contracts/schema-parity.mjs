import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const require = createRequire(import.meta.url);
const contracts = require(resolve(repoRoot, 'packages/contracts/dist/index.js'));

const OPENAPI_URL = process.env.AGENT_OPENAPI_URL || 'http://127.0.0.1:8090/openapi.json';
const AGENT_URL = process.env.AGENT_BASE_URL || OPENAPI_URL.replace(/\/openapi\.json$/, '');
const AGENT_SECRET = process.env.AGENT_INTERNAL_SECRET || 'verune-docker-agent-secret-16c';
const EVIDENCE_PATH = resolve(repoRoot, 'docs/qa/evidence/full-suite/contracts/schema-parity.json');

function resolveRef(spec, schema) {
  if (!schema) return null;
  if (schema.$ref) {
    const parts = schema.$ref.replace(/^#\//, '').split('/');
    let cur = spec;
    for (const p of parts) cur = cur?.[p];
    return cur ?? null;
  }
  return schema;
}

function getPropertyInfo(spec, propSchema) {
  if (!propSchema) return { types: ['unknown'], nullable: false, enumValues: null, raw: null };
  const resolved = resolveRef(spec, propSchema) || propSchema;
  const nullable = Boolean(
    Array.isArray(resolved.anyOf) && resolved.anyOf.some(item => item?.type === 'null'),
  );
  const branches = Array.isArray(resolved.anyOf)
    ? resolved.anyOf.filter(item => item?.type !== 'null').map(item => resolveRef(spec, item) || item)
    : [resolved];

  const types = new Set();
  let enumValues = null;
  for (const b of branches) {
    if (Array.isArray(b.enum)) {
      enumValues = [...(enumValues || []), ...b.enum];
      types.add('enum');
    } else if (b.const !== undefined) {
      enumValues = [...(enumValues || []), b.const];
      types.add('literal');
    } else if (b.type) {
      types.add(b.type);
    } else if (b.prefixItems) {
      types.add(`tuple(${b.prefixItems.length})`);
    } else {
      types.add('any');
    }
  }
  return {
    types: [...types].sort(),
    nullable,
    enumValues: enumValues ? [...new Set(enumValues)] : null,
    min: resolved.minimum ?? branches.find(b => b.minimum !== undefined)?.minimum ?? null,
    max: resolved.maximum ?? branches.find(b => b.maximum !== undefined)?.maximum ?? null,
    default: resolved.default,
    hasDefault: Object.prototype.hasOwnProperty.call(resolved, 'default'),
    raw: resolved,
  };
}

function zodSchemaShape(zodSchema) {
  if (!zodSchema) return null;
  if (zodSchema._zod?.def?.shape) return zodSchema._zod.def.shape;
  if (zodSchema.shape) return zodSchema.shape;
  return null;
}

function zodEnumValues(zodSchema) {
  if (!zodSchema) return null;
  if (Array.isArray(zodSchema.options)) return zodSchema.options;
  if (zodSchema._zod?.def?.entries) return Object.values(zodSchema._zod.def.entries);
  return null;
}

function unwrapZod(schema) {
  let cur = schema;
  let optional = false;
  let nullable = false;
  let hasDefault = false;
  const constraints = {};
  for (let i = 0; i < 10 && cur; i += 1) {
    const def = cur._zod?.def || cur.def;
    const t = def?.type;
    if (t === 'optional') {
      optional = true;
      cur = def.innerType;
    } else if (t === 'default' || t === 'prefault') {
      hasDefault = true;
      optional = true;
      cur = def.innerType;
    } else if (t === 'nullable') {
      nullable = true;
      cur = def.innerType;
    } else if (t === 'pipe') {
      cur = def.in;
    } else {
      break;
    }
  }
  const def = cur?._zod?.def || cur?.def;
  if (Array.isArray(def?.checks)) {
    for (const chk of def.checks) {
      const cdef = chk?._zod?.def;
      if (cdef?.check === 'greater_than') {
        constraints.min = cdef.inclusive ? cdef.value : `>${cdef.value}`;
      } else if (cdef?.check === 'less_than') {
        constraints.max = cdef.inclusive ? cdef.value : `<${cdef.value}`;
      } else if (cdef?.check === 'number_format' && cdef.format?.includes('int')) {
        constraints.isInt = true;
      }
    }
  }
  let kind = def?.type || 'unknown';
  if (kind === 'number' && constraints.isInt) kind = 'integer';
  if (kind === 'tuple') kind = `tuple(${def?.items?.length ?? 0})`;
  return {
    kind,
    optional,
    nullable,
    hasDefault,
    enumValues: kind === 'enum' ? zodEnumValues(cur) : kind === 'literal' ? def?.values ?? [def?.value] : null,
    constraints,
  };
}

function compareTypeCompatibility(zodInfo, pyInfo) {
  const z = zodInfo.kind;
  const pyTypes = pyInfo.types;
  if (pyTypes.includes('any')) return { compatible: true, note: 'Pydantic allows Any' };
  if (z === 'unknown' || z === 'any') return { compatible: true, note: 'Zod allows unknown/any' };
  if (z === 'enum' && (pyTypes.includes('enum') || pyTypes.includes('literal'))) {
    const zSet = new Set(zodInfo.enumValues || []);
    const pSet = new Set(pyInfo.enumValues || []);
    const onlyInZod = [...zSet].filter(v => !pSet.has(v));
    const onlyInPy = [...pSet].filter(v => !zSet.has(v));
    return {
      compatible: onlyInZod.length === 0 && onlyInPy.length === 0,
      onlyInZod,
      onlyInPy,
    };
  }
  if (z === 'enum' && pyTypes.includes('string')) {
    return {
      compatible: false,
      severity: 'P3',
      note: `Zod constrains enum [${(zodInfo.enumValues || []).join(', ')}] while Pydantic uses unconstrained str`,
    };
  }
  if (z === 'literal' && pyTypes.includes('literal')) {
    const zVal = zodInfo.enumValues?.[0];
    const pVal = pyInfo.enumValues?.[0];
    return { compatible: zVal === pVal, note: zVal === pVal ? null : `literal mismatch ${zVal} vs ${pVal}` };
  }
  if (z === 'integer' && pyTypes.includes('integer')) return { compatible: true };
  if (z === 'number' && (pyTypes.includes('number') || pyTypes.includes('integer'))) return { compatible: true };
  if (z === 'string' && pyTypes.includes('string')) return { compatible: true };
  if (z === 'boolean' && pyTypes.includes('boolean')) return { compatible: true };
  if (z === 'array' && pyTypes.includes('array')) return { compatible: true };
  if (z === 'object' && pyTypes.includes('object')) return { compatible: true };
  if (z === 'record' && pyTypes.includes('object')) return { compatible: true };
  if (z.startsWith('tuple(') && pyTypes.includes(z)) return { compatible: true };
  if (z.startsWith('tuple(') && pyTypes.includes('array')) {
    return { compatible: true, note: 'OpenAPI represents tuple as array/prefixItems' };
  }
  return { compatible: false, note: `Type mismatch: Zod=${z} vs Pydantic=${pyTypes.join('|')}` };
}

function compareObjectSchemas({ name, zodSchema, pySchemaName, spec, mappedFields = {}, allowedZodOnly = [], allowedPyOnly = [] }) {
  const pySchema = spec.components?.schemas?.[pySchemaName];
  if (!pySchema) {
    return {
      name,
      pySchemaName,
      status: 'fail',
      error: `Missing Pydantic schema '${pySchemaName}' in /openapi.json`,
      checks: 0,
      passed: 0,
      failed: 1,
      drifts: [{ severity: 'P1', kind: 'missing_schema', detail: `OpenAPI missing ${pySchemaName}` }],
    };
  }
  const zShape = zodSchemaShape(zodSchema);
  if (!zShape) {
    return {
      name,
      pySchemaName,
      status: 'fail',
      error: `Missing Zod shape for '${name}'`,
      checks: 0,
      passed: 0,
      failed: 1,
      drifts: [{ severity: 'P1', kind: 'missing_zod_shape', detail: `Zod schema ${name} has no object shape` }],
    };
  }

  const pyProps = pySchema.properties || {};
  const pyRequired = new Set(pySchema.required || []);
  const zKeys = Object.keys(zShape);
  const pKeys = Object.keys(pyProps);

  const reverseMap = {};
  for (const [zk, pk] of Object.entries(mappedFields)) reverseMap[pk] = zk;

  const matched = [];
  const drifts = [];
  let checks = 0;
  let passed = 0;

  // Check every Zod field against Pydantic
  for (const zk of zKeys) {
    const pk = mappedFields[zk] ?? zk;
    if (!Object.prototype.hasOwnProperty.call(pyProps, pk)) {
      if (allowedZodOnly.includes(zk)) {
        matched.push({ zodField: zk, pyField: null, status: 'allowed_zod_only' });
        checks += 1;
        passed += 1;
      } else {
        checks += 1;
        drifts.push({
          severity: 'P2',
          kind: 'missing_in_pydantic',
          field: zk,
          detail: `Field '${zk}' exists in Zod ${name} but missing in Pydantic ${pySchemaName}`,
        });
      }
      continue;
    }

    checks += 1;
    const zInfo = unwrapZod(zShape[zk]);
    const pInfo = getPropertyInfo(spec, pyProps[pk]);
    const typeCmp = compareTypeCompatibility(zInfo, pInfo);
    const constraintNotes = [];
    if (typeof zInfo.constraints.max === 'number' && pInfo.max === null) {
      constraintNotes.push(`Zod enforces max=${zInfo.constraints.max}, Pydantic has no maximum`);
    }
    if (typeof zInfo.constraints.min === 'number' && pInfo.min === null && zInfo.kind !== 'integer') {
      constraintNotes.push(`Zod enforces min=${zInfo.constraints.min}, Pydantic has no minimum`);
    }
    if (zInfo.constraints.min !== undefined && pInfo.min !== null && zInfo.constraints.min !== pInfo.min) {
      constraintNotes.push(`min mismatch: Zod=${zInfo.constraints.min} vs Pydantic=${pInfo.min}`);
    }
    if (zInfo.constraints.max !== undefined && pInfo.max !== null && zInfo.constraints.max !== pInfo.max) {
      constraintNotes.push(`max mismatch: Zod=${zInfo.constraints.max} vs Pydantic=${pInfo.max}`);
    }

    const fieldResult = {
      zodField: zk,
      pyField: pk,
      zodType: zInfo.kind,
      pyType: pInfo.types.join('|'),
      zodRequired: !zInfo.optional,
      pyRequired: pyRequired.has(pk),
      zodNullable: zInfo.nullable,
      pyNullable: pInfo.nullable,
      status: typeCmp.compatible && constraintNotes.length === 0 ? 'match' : 'drift',
    };
    if (typeCmp.note) fieldResult.note = typeCmp.note;
    if (constraintNotes.length) fieldResult.constraintNotes = constraintNotes;

    if (!typeCmp.compatible) {
      drifts.push({
        severity: typeCmp.severity || 'P2',
        kind: 'type_or_enum_drift',
        field: `${zk} <-> ${pk}`,
        detail: typeCmp.note || `Enum diff: onlyInZod=${JSON.stringify(typeCmp.onlyInZod)} onlyInPy=${JSON.stringify(typeCmp.onlyInPy)}`,
      });
    } else if (constraintNotes.length > 0) {
      passed += 1; // Wire type compatible, constraint tightness differs
      drifts.push({
        severity: 'P3',
        kind: 'constraint_drift',
        field: `${zk} <-> ${pk}`,
        detail: constraintNotes.join('; '),
      });
    } else {
      passed += 1;
    }
    matched.push(fieldResult);
  }

  // Check Pydantic-only fields
  for (const pk of pKeys) {
    const zk = reverseMap[pk] ?? pk;
    if (!Object.prototype.hasOwnProperty.call(zShape, zk)) {
      if (allowedPyOnly.includes(pk)) {
        matched.push({ zodField: null, pyField: pk, status: 'allowed_py_only' });
        checks += 1;
        passed += 1;
      } else {
        checks += 1;
        drifts.push({
          severity: 'P2',
          kind: 'missing_in_zod',
          field: pk,
          detail: `Field '${pk}' exists in Pydantic ${pySchemaName} but missing in Zod ${name}`,
        });
      }
    }
  }

  const hardFails = drifts.filter(d => d.severity === 'P0' || d.severity === 'P1' || d.severity === 'P2').length;
  return {
    name,
    pySchemaName,
    status: hardFails === 0 ? (drifts.length === 0 ? 'pass' : 'pass_with_warnings') : 'fail',
    zodFieldCount: zKeys.length,
    pyFieldCount: pKeys.length,
    checks,
    passed,
    failed: hardFails,
    warnings: drifts.filter(d => d.severity === 'P3').length,
    fields: matched,
    drifts,
  };
}

function compareEnum({ name, zodSchema, pySchemaName, pyPropName, expectedValues, spec }) {
  const zVals = zodEnumValues(zodSchema);
  let pVals = null;
  let pySource = 'expected_literal';
  if (pySchemaName && spec.components?.schemas?.[pySchemaName]) {
    const s = spec.components.schemas[pySchemaName];
    const info = pyPropName ? getPropertyInfo(spec, s.properties?.[pyPropName]) : getPropertyInfo(spec, s);
    pVals = info.enumValues;
    pySource = pyPropName ? `${pySchemaName}.${pyPropName}` : pySchemaName;
  } else if (expectedValues) {
    pVals = expectedValues;
  }
  const zSet = new Set(zVals || []);
  const pSet = new Set(pVals || []);
  const onlyInZod = [...zSet].filter(v => !pSet.has(v));
  const onlyInPy = [...pSet].filter(v => !zSet.has(v));
  const ok = zVals && pVals && onlyInZod.length === 0 && onlyInPy.length === 0;
  return {
    name,
    pySource,
    status: ok ? 'pass' : 'fail',
    zodValues: zVals,
    pyValues: pVals,
    onlyInZod,
    onlyInPy,
  };
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.json();
}

async function main() {
  const report = {
    ranAtIso: new Date().toISOString(),
    openApiUrl: OPENAPI_URL,
    agentVersion: null,
    openApiSchemaCount: 0,
    openApiSchemaNames: [],
    note: 'Zod schemas in @verune/contracts use extractionResultSchema->invoiceExtractedFieldsSchema/XmlParsedFields, matchResultSchema->ExpenseMatchResponse, agentMonitorSchema->agentMonitorMetricsSchema, benchmarkReportSchema->agentBenchmarkReportSchema',
    objectComparisons: [],
    enumComparisons: [],
    livePayloadChecks: [],
    summary: { totalChecks: 0, passed: 0, failed: 0, warnings: 0, status: 'PASS' },
  };

  const spec = await fetchJson(OPENAPI_URL);
  report.agentVersion = spec.info?.version ?? null;
  report.openApiSchemaNames = Object.keys(spec.components?.schemas || {}).sort();
  report.openApiSchemaCount = report.openApiSchemaNames.length;

  // 1. Object schema comparisons (Zod v4 <-> Pydantic v2 OpenAPI)
  const comparisons = [
    compareObjectSchemas({
      name: 'ocrBoundingBoxSchema',
      zodSchema: contracts.ocrBoundingBoxSchema,
      pySchemaName: 'OcrBoundingBox',
      spec,
    }),
    compareObjectSchemas({
      name: 'invoiceLineItemSchema',
      zodSchema: contracts.invoiceLineItemSchema,
      pySchemaName: 'LineItem',
      spec,
    }),
    compareObjectSchemas({
      name: 'invoiceExtractedFieldsSchema',
      zodSchema: contracts.invoiceExtractedFieldsSchema,
      pySchemaName: 'XmlParsedFields',
      spec,
      // XmlParsedFields is the full ND123 XML superset; API maps the 8 core fields into extractedFields
      allowedPyOnly: [
        'templateCode',
        'taxAuthorityCode',
        'sellerName',
        'buyerName',
        'sellerBankAccount',
        'sellerBankName',
        'currency',
        'discountVnd',
        'feeVnd',
        'vatRate',
        'isAdjustment',
        'hasDigitalSignature',
        'signatureValid',
        'signatureSellerSigned',
        'signatureCqtSigned',
        'signatureDigestVerified',
        'signatureSubject',
        'vatFormulaValid',
        'lineItems',
      ],
    }),
    compareObjectSchemas({
      name: 'fraudFlagSchema',
      zodSchema: contracts.fraudFlagSchema,
      pySchemaName: 'FraudFlag',
      spec,
    }),
    compareObjectSchemas({
      name: 'expenseMismatchReasonSchema',
      zodSchema: contracts.expenseMismatchReasonSchema,
      pySchemaName: 'ExpenseMismatchReason',
      spec,
    }),
    compareObjectSchemas({
      name: 'demoSampleDescriptorSchema',
      zodSchema: contracts.demoSampleDescriptorSchema,
      pySchemaName: 'DemoSampleDescriptor',
      spec,
    }),
    compareObjectSchemas({
      name: 'agentLatencyPercentilesSchema',
      zodSchema: contracts.agentLatencyPercentilesSchema,
      pySchemaName: 'LatencyPercentiles',
      spec,
    }),
    compareObjectSchemas({
      name: 'agentCircuitBreakerStateSchema',
      zodSchema: contracts.agentCircuitBreakerStateSchema,
      pySchemaName: 'CircuitBreakerState',
      spec,
    }),
    compareObjectSchemas({
      name: 'agentExtractionTraceSchema',
      zodSchema: contracts.agentExtractionTraceSchema,
      pySchemaName: 'ExtractionTraceSummary',
      spec,
    }),
    compareObjectSchemas({
      name: 'agentMonitorMetricsSchema',
      zodSchema: contracts.agentMonitorMetricsSchema,
      pySchemaName: 'AgentMonitorMetricsResponse',
      spec,
      // dbStats and errorMessage are enriched by NestJS API before returning to Web
      allowedZodOnly: ['dbStats', 'errorMessage'],
    }),
    compareObjectSchemas({
      name: 'agentBenchmarkCaseResultSchema',
      zodSchema: contracts.agentBenchmarkCaseResultSchema,
      pySchemaName: 'BenchmarkCaseResult',
      spec,
    }),
    compareObjectSchemas({
      name: 'agentBenchmarkFormatSummarySchema',
      zodSchema: contracts.agentBenchmarkFormatSummarySchema,
      pySchemaName: 'BenchmarkFormatSummary',
      spec,
    }),
    compareObjectSchemas({
      name: 'agentBenchmarkReportSchema',
      zodSchema: contracts.agentBenchmarkReportSchema,
      pySchemaName: 'BenchmarkReport',
      spec,
    }),
  ];

  // Also explicitly compare ExpenseMatchResponse vs API's ExpenseMatchResult / InvoicePrecheckResponse
  const matchPySchema = spec.components?.schemas?.ExpenseMatchResponse;
  const matchPyFields = Object.keys(matchPySchema?.properties || {});
  const precheckShape = zodSchemaShape(contracts.invoicePrecheckResponseSchema);
  const matchOverlapFields = ['matchStatus', 'mismatchReasons', 'fraudFindings', 'withinTolerance', 'deltaTotalVnd', 'warnings'];
  const matchMissingInPrecheck = matchOverlapFields.filter(f => !Object.prototype.hasOwnProperty.call(precheckShape || {}, f));
  const matchUnmappedFromAgent = matchPyFields.filter(f => !matchOverlapFields.includes(f));
  comparisons.push({
    name: 'ExpenseMatchResponse <-> invoicePrecheckResponseSchema (match slice)',
    pySchemaName: 'ExpenseMatchResponse',
    status: matchMissingInPrecheck.length === 0 ? (matchUnmappedFromAgent.length ? 'pass_with_warnings' : 'pass') : 'fail',
    zodFieldCount: matchOverlapFields.length,
    pyFieldCount: matchPyFields.length,
    checks: matchPyFields.length,
    passed: matchPyFields.length - matchMissingInPrecheck.length,
    failed: matchMissingInPrecheck.length,
    warnings: matchUnmappedFromAgent.length,
    fields: matchPyFields.map(f => ({
      pyField: f,
      inPrecheckSchema: Boolean(precheckShape?.[f]),
      note: f === 'warnings' ? 'Present in agent ExpenseMatchResponse & Zod invoicePrecheckResponseSchema; verify API client forwards it' : undefined,
    })),
    drifts: matchUnmappedFromAgent.map(f => ({
      severity: 'P3',
      kind: 'agent_extra_field',
      field: f,
      detail: `Agent ExpenseMatchResponse returns '${f}', not forwarded on Zod invoicePrecheckResponseSchema`,
    })),
  });

  // Also verify ExtractDocumentResponse shape explicitly
  const extPyProps = Object.keys(spec.components?.schemas?.ExtractDocumentResponse?.properties || {});
  const expectedExtPyProps = [
    'docType',
    'extractionProvider',
    'rawText',
    'ocrFields',
    'fieldConfidences',
    'signatureDetails',
    'boundingBoxes',
    'xmlParsedFields',
    'lineItems',
    'overallConfidence',
    'warnings',
  ];
  const extMissing = expectedExtPyProps.filter(f => !extPyProps.includes(f));
  comparisons.push({
    name: 'ExtractDocumentResponse contract shape',
    pySchemaName: 'ExtractDocumentResponse',
    status: extMissing.length === 0 ? 'pass' : 'fail',
    zodFieldCount: expectedExtPyProps.length,
    pyFieldCount: extPyProps.length,
    checks: expectedExtPyProps.length,
    passed: expectedExtPyProps.length - extMissing.length,
    failed: extMissing.length,
    warnings: 0,
    drifts: extMissing.map(f => ({
      severity: 'P1',
      kind: 'missing_in_pydantic',
      field: f,
      detail: `Expected ExtractDocumentResponse field '${f}' missing from /openapi.json`,
    })),
  });

  report.objectComparisons = comparisons;

  // 2. Enum comparisons
  report.enumComparisons = [
    compareEnum({
      name: 'fraudCodeSchema',
      zodSchema: contracts.fraudCodeSchema,
      pySchemaName: 'FraudFlag',
      pyPropName: 'code',
      spec,
    }),
    compareEnum({
      name: 'fraudSeveritySchema',
      zodSchema: contracts.fraudSeveritySchema,
      pySchemaName: 'FraudFlag',
      pyPropName: 'severity',
      spec,
    }),
    compareEnum({
      name: 'expenseMatchStatusSchema (match subset)',
      zodSchema: contracts.expenseMatchStatusSchema,
      pySchemaName: 'ExpenseMatchResponse',
      pyPropName: 'matchStatus',
      expectedValues: ['matched', 'mismatch'],
      spec,
    }),
    compareEnum({
      name: 'expenseStatusSchema (9 canonical statuses)',
      zodSchema: contracts.expenseStatusSchema,
      expectedValues: ['assigned', 'processing', 'matched', 'mismatch', 'proposed', 'approved', 'rejected', 'failed', 'cancelled'],
      spec,
    }),
    compareEnum({
      name: 'extractionJobStatusSchema (5 canonical statuses)',
      zodSchema: contracts.extractionJobStatusSchema,
      expectedValues: ['queued', 'processing', 'retrying', 'completed', 'failed'],
      spec,
    }),
    compareEnum({
      name: 'notificationTypeSchema (10 canonical types)',
      zodSchema: contracts.notificationTypeSchema,
      expectedValues: [
        'EXPENSE_ASSIGNED',
        'INVOICE_UPLOADED',
        'EXTRACTION_COMPLETED',
        'EXTRACTION_FAILED',
        'EXPENSE_PROPOSED',
        'EXPENSE_DECIDED',
        'REUPLOAD_REQUESTED',
        'EXPENSE_REOPENED',
        'COMMENT_ADDED',
        'PASSWORD_RESET_REQUESTED',
      ],
      spec,
    }),
    compareEnum({
      name: 'ocrBoundingBox.source',
      zodSchema: contracts.ocrBoundingBoxSchema.shape.source._zod.def.innerType,
      pySchemaName: 'OcrBoundingBox',
      pyPropName: 'source',
      spec,
    }),
    compareEnum({
      name: 'ocrBoundingBox.mapping',
      zodSchema: contracts.ocrBoundingBoxSchema.shape.mapping._zod.def.innerType,
      pySchemaName: 'OcrBoundingBox',
      pyPropName: 'mapping',
      spec,
    }),
  ];

  // Note: expenseMatchStatusSchema legitimately adds 'pending' (pre-extraction DB state)
  const matchEnum = report.enumComparisons.find(e => e.name.startsWith('expenseMatchStatusSchema'));
  if (matchEnum && matchEnum.onlyInZod.length === 1 && matchEnum.onlyInZod[0] === 'pending' && matchEnum.onlyInPy.length === 0) {
    matchEnum.status = 'pass';
    matchEnum.note = "'pending' is the DB/API pre-extraction state; Agent returns 'matched' | 'mismatch'";
  }

  // 3. Parse REAL live payloads from Agent through Zod v4 schemas
  const authHeaders = { 'x-agent-internal-secret': AGENT_SECRET };
  try {
    const samples = await fetchJson(`${AGENT_URL}/internal/v1/demo/samples`, authHeaders);
    const parsedSamples = [];
    for (const s of samples) {
      const r = contracts.demoSampleDescriptorSchema.safeParse(s);
      parsedSamples.push({ id: s.id, ok: r.success, error: r.success ? null : r.error.issues });
    }
    report.livePayloadChecks.push({
      name: 'GET /internal/v1/demo/samples -> demoSampleDescriptorSchema',
      count: samples.length,
      passed: parsedSamples.filter(p => p.ok).length,
      failed: parsedSamples.filter(p => !p.ok).length,
      status: parsedSamples.every(p => p.ok) ? 'pass' : 'fail',
      details: parsedSamples,
    });
  } catch (err) {
    report.livePayloadChecks.push({
      name: 'GET /internal/v1/demo/samples -> demoSampleDescriptorSchema',
      status: 'fail',
      error: err.message,
    });
  }

  // Live monitor metrics -> agentMonitorMetricsSchema (with synthetic dbStats since API attaches it)
  try {
    const metrics = await fetchJson(`${AGENT_URL}/internal/v1/monitor/metrics`, authHeaders);
    const enriched = {
      ...metrics,
      dbStats: {
        totalInvoices: 0,
        totalOverrides: 0,
        invoicesWithoutOverride: 0,
        firstPassAccuracyPct: 100,
        fieldOverrideCounts: {},
        jobTotalCount: 0,
        jobCompletedCount: 0,
        jobFailedCount: 0,
        jobSuccessRatePct: 100,
        avgJobDurationMs: 0,
      },
    };
    const r = contracts.agentMonitorMetricsSchema.safeParse(enriched);
    report.livePayloadChecks.push({
      name: 'GET /internal/v1/monitor/metrics (+dbStats) -> agentMonitorMetricsSchema',
      status: r.success ? 'pass' : 'fail',
      error: r.success ? null : r.error.issues,
      activeModels: metrics.activeModels ?? null,
    });
  } catch (err) {
    report.livePayloadChecks.push({
      name: 'GET /internal/v1/monitor/metrics (+dbStats) -> agentMonitorMetricsSchema',
      status: 'fail',
      error: err.message,
    });
  }

  // Live extract + match using sample PDF/XML
  try {
    const sampleRes = await fetch(`${AGENT_URL}/internal/v1/demo/samples/SAMPLE_CLEAN_XML/download`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(15000),
    });
    const xmlBuf = Buffer.from(await sampleRes.arrayBuffer());
    const extractRes = await fetch(`${AGENT_URL}/internal/v1/reconciliation/extract`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        filename: 'SAMPLE_CLEAN_XML.xml',
        mimeType: 'application/xml',
        docType: 'invoice_xml',
        contentBase64: xmlBuf.toString('base64'),
      }),
      signal: AbortSignal.timeout(30000),
    });
    const ext = await extractRes.json();
    const coreFieldsParsed = contracts.invoiceExtractedFieldsSchema.safeParse(ext.ocrFields);
    const linesParsed = (ext.lineItems || []).map(li => contracts.invoiceLineItemSchema.safeParse(li));
    const bboxesParsed = (ext.boundingBoxes || []).map(bb => contracts.ocrBoundingBoxSchema.safeParse(bb));
    const sigParsed = ext.signatureDetails ? contracts.invoiceSignatureDetailsSchema.safeParse(ext.signatureDetails) : { success: true };

    const matchRes = await fetch(`${AGENT_URL}/internal/v1/expenses/match`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        expected: {
          code: 'EXP-PARITY-1',
          expectedSubtotalVnd: ext.ocrFields.subtotalVnd,
          expectedVatVnd: ext.ocrFields.vatAmountVnd,
          expectedTotalVnd: ext.ocrFields.totalVnd,
          vendorTaxCode: ext.ocrFields.sellerTaxCode,
          buyerTaxCode: ext.ocrFields.buyerTaxCode,
          currency: 'VND',
        },
        extracted: ext.ocrFields,
        runFraudShield: true,
        hasDigitalSignature: ext.xmlParsedFields?.hasDigitalSignature ?? null,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const match = await matchRes.json();
    const reasonsParsed = (match.mismatchReasons || []).map(m => contracts.expenseMismatchReasonSchema.safeParse(m));
    const fraudParsed = (match.fraudFindings || []).map(f => contracts.fraudFlagSchema.safeParse(f));

    const ok =
      extractRes.ok &&
      matchRes.ok &&
      coreFieldsParsed.success &&
      sigParsed.success &&
      linesParsed.every(x => x.success) &&
      bboxesParsed.every(x => x.success) &&
      reasonsParsed.every(x => x.success) &&
      fraudParsed.every(x => x.success);

    report.livePayloadChecks.push({
      name: 'POST extract + match (SAMPLE_CLEAN_XML) -> Zod v4 schemas',
      status: ok ? 'pass' : 'fail',
      provider: ext.extractionProvider,
      matchStatus: match.matchStatus,
      lineItemsCount: linesParsed.length,
      boundingBoxesCount: bboxesParsed.length,
      errors: {
        coreFields: coreFieldsParsed.success ? null : coreFieldsParsed.error.issues,
        signatureDetails: sigParsed.success ? null : sigParsed.error.issues,
        lineItems: linesParsed.filter(x => !x.success).map(x => x.error.issues),
        boundingBoxes: bboxesParsed.filter(x => !x.success).map(x => x.error.issues),
        reasons: reasonsParsed.filter(x => !x.success).map(x => x.error.issues),
        fraud: fraudParsed.filter(x => !x.success).map(x => x.error.issues),
      },
    });
  } catch (err) {
    report.livePayloadChecks.push({
      name: 'POST extract + match (SAMPLE_CLEAN_XML) -> Zod v4 schemas',
      status: 'fail',
      error: err.message,
    });
  }

  // Live benchmark payload check (if fast enough, run against real agent)
  try {
    const bm = await fetchJson(`${AGENT_URL}/internal/v1/monitor/benchmark`, {
      ...authHeaders,
      // POST required
    }).catch(async () => {
      const res = await fetch(`${AGENT_URL}/internal/v1/monitor/benchmark`, {
        method: 'POST',
        headers: authHeaders,
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    });
    const r = contracts.agentBenchmarkReportSchema.safeParse(bm);
    report.livePayloadChecks.push({
      name: 'POST /internal/v1/monitor/benchmark -> agentBenchmarkReportSchema',
      status: r.success ? 'pass' : 'fail',
      totalCases: bm.totalCases,
      passedCases: bm.passedCases,
      allGatesPassed: bm.gates?.allPassed,
      error: r.success ? null : r.error.issues,
    });
  } catch (err) {
    report.livePayloadChecks.push({
      name: 'POST /internal/v1/monitor/benchmark -> agentBenchmarkReportSchema',
      status: 'fail',
      error: err.message,
    });
  }

  // Check camelCase / snake_case boundary: Agent API returns camelCase; DB uses snake_case
  const objTotal = comparisons.length;
  const objPass = comparisons.filter(c => c.status !== 'fail').length;
  const objFail = objTotal - objPass;
  const objWarnings = comparisons.reduce((acc, c) => acc + (c.warnings || 0), 0);

  const enumTotal = report.enumComparisons.length;
  const enumPass = report.enumComparisons.filter(e => e.status === 'pass').length;
  const enumFail = enumTotal - enumPass;

  const liveTotal = report.livePayloadChecks.length;
  const livePass = report.livePayloadChecks.filter(l => l.status === 'pass').length;
  const liveFail = liveTotal - livePass;

  report.summary = {
    totalChecks: objTotal + enumTotal + liveTotal,
    passed: objPass + enumPass + livePass,
    failed: objFail + enumFail + liveFail,
    warnings: objWarnings,
    breakdown: {
      objectSchemas: { total: objTotal, passed: objPass, failed: objFail, warnings: objWarnings },
      enums: { total: enumTotal, passed: enumPass, failed: enumFail },
      livePayloads: { total: liveTotal, passed: livePass, failed: liveFail },
    },
    status: objFail + enumFail + liveFail === 0 ? (objWarnings > 0 ? 'PASS_WITH_WARNINGS' : 'PASS') : 'FAIL',
  };

  await mkdir(dirname(EVIDENCE_PATH), { recursive: true });
  await writeFile(EVIDENCE_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report.summary, null, 2));
  if (report.summary.failed > 0) process.exitCode = 1;
}

main().catch(async err => {
  const failReport = {
    ranAtIso: new Date().toISOString(),
    openApiUrl: OPENAPI_URL,
    summary: { status: 'BLOCKED', error: err.message },
  };
  await mkdir(dirname(EVIDENCE_PATH), { recursive: true });
  await writeFile(EVIDENCE_PATH, JSON.stringify(failReport, null, 2), 'utf8');
  console.error('Schema parity failed:', err.message);
  process.exitCode = 1;
});
