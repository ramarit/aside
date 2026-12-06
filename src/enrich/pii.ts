import type { PiiCategory, PiiClassification, SchemaIR } from "../ir/types.js";
import { toSnakeCase } from "../util/strings.js";

const EXACT_RULES: Array<{ category: PiiCategory; names: string[] }> = [
  {
    category: "email",
    names: [
      "email",
      "email_address",
      "user_email",
      "contact_email",
      "billing_email",
      "work_email",
      "personal_email",
      "primary_email",
      "secondary_email",
      "alternate_email",
      "recovery_email",
      "customer_email",
      "account_email",
      "owner_email",
      "recipient_email",
      "payer_email",
    ],
  },
  {
    category: "phone",
    names: [
      "phone",
      "phone_number",
      "mobile",
      "mobile_number",
      "tel",
      "telephone",
      "telephone_number",
      "whatsapp",
      "whatsapp_number",
      "cell",
      "cell_phone",
      "contact_phone",
      "billing_phone",
      "work_phone",
      "home_phone",
      "primary_phone",
      "alternate_phone",
      "fax",
      "fax_number",
    ],
  },
  {
    category: "name",
    names: [
      "first_name",
      "last_name",
      "full_name",
      "legal_name",
      "middle_name",
      "given_name",
      "family_name",
      "surname",
      "maiden_name",
      "preferred_name",
    ],
  },
  {
    category: "address",
    names: [
      "address",
      "street_address",
      "address_line_1",
      "address_line_2",
      "address_line_3",
      "postal_code",
      "zip_code",
      "mailing_address",
      "home_address",
      "billing_address",
      "shipping_address",
      "physical_address",
      "residential_address",
      "work_address",
    ],
  },
  {
    category: "dob",
    names: ["dob", "date_of_birth", "birth_date", "birthday", "birthdate"],
  },
  {
    category: "gov_id",
    names: [
      "ssn",
      "sin",
      "nin",
      "tax_id",
      "ein",
      "passport_number",
      "drivers_license",
      "driver_license",
      "national_id",
      "government_id",
      "itin",
      "tax_identification_number",
      "passport",
      "social_security_number",
    ],
  },
  {
    category: "financial",
    names: [
      "iban",
      "routing_number",
      "account_number",
      "card_last4",
      "bank_account",
      "bank_account_number",
      "credit_card_number",
      "card_number",
      "cvc",
      "cvv",
      "bic",
      "swift",
      "sort_code",
      "payment_account_number",
    ],
  },
  {
    category: "ip_or_device",
    names: [
      "ip",
      "ip_address",
      "last_ip",
      "user_agent",
      "device_id",
      "mac_address",
      "device_fingerprint",
      "advertising_id",
      "idfa",
    ],
  },
  {
    category: "credential",
    names: [
      "password",
      "password_hash",
      "api_key",
      "access_token",
      "refresh_token",
      "secret",
      "secret_key",
      "private_key",
      "auth_token",
      "session_token",
      "client_secret",
      "api_secret",
      "encryption_key",
      "signing_key",
      "recovery_code",
      "one_time_password",
      "otp_secret",
      "passcode",
    ],
  },
  {
    category: "health",
    names: [
      "diagnosis",
      "medical_record",
      "medical_record_number",
      "patient_id",
      "health_condition",
      "medication",
      "prescription",
      "insurance_id",
      "blood_type",
    ],
  },
];

const PATTERN_RULES: Array<{ category: PiiCategory; suffixes: string[] }> = [
  { category: "email", suffixes: ["_email", "_email_address"] },
  { category: "phone", suffixes: ["_phone", "_phone_number", "_mobile", "_mobile_number", "_tel", "_whatsapp"] },
  { category: "name", suffixes: ["_first_name", "_last_name", "_full_name", "_legal_name", "_middle_name", "_given_name", "_family_name", "_surname"] },
  { category: "address", suffixes: ["_address", "_street_address", "_postal_code", "_zip_code", "_mailing_address"] },
  { category: "dob", suffixes: ["_dob", "_date_of_birth", "_birth_date", "_birthday"] },
  { category: "gov_id", suffixes: ["_ssn", "_sin", "_tax_id", "_passport_number", "_drivers_license", "_national_id", "_government_id"] },
  { category: "financial", suffixes: ["_iban", "_routing_number", "_account_number", "_card_last4", "_bank_account", "_sort_code"] },
  { category: "ip_or_device", suffixes: ["_ip", "_ip_address", "_user_agent", "_device_id", "_fingerprint"] },
  { category: "credential", suffixes: ["_password", "_password_hash", "_api_key", "_access_token", "_refresh_token", "_secret", "_private_key", "_auth_token", "_session_token"] },
  { category: "health", suffixes: ["_diagnosis", "_medical_record", "_patient_id", "_prescription", "_medication"] },
];

const EXCLUSION_PREFIXES = [
  "has_",
  "is_",
  "can_",
  "should_",
  "allow_",
  "allows_",
  "enable_",
  "enabled_",
  "supports_",
];

const EXCLUSION_SUFFIXES = [
  "_verified",
  "_unverified",
  "_verified_at",
  "_verification",
  "_count",
  "_enabled",
  "_disabled",
  "_required",
  "_status",
  "_type",
  "_provider",
  "_domain",
  "_template",
  "_templates",
  "_preference",
  "_preferences",
  "_settings",
  "_setting",
  "_policy",
  "_format",
  "_sent",
  "_sent_at",
  "_bounced",
  "_delivered",
  "_clicked",
  "_opened",
  "_subscribed",
  "_opt_in",
  "_optin",
  "_consent",
  "_notification",
  "_notifications",
  "_source",
  "_method",
  "_score",
  "_level",
  "_created_at",
  "_updated_at",
  "_deleted_at",
  "_expires_at",
  "_last_used_at",
];

const STRIP_PREFIXES = [
  "user",
  "customer",
  "account",
  "profile",
  "org",
  "organization",
  "company",
  "billing",
  "contact",
  "personal",
  "primary",
  "secondary",
  "alternate",
  "work",
  "home",
  "shipping",
  "mailing",
  "payment",
  "payer",
  "applicant",
  "employee",
  "member",
  "owner",
];

const STRIP_SUFFIXES = ["_encrypted", "_ciphertext", "_hash", "_value", "_raw", "_text", "_data"];

/**
 * Deterministic, offline PII classifier. This runs before any LLM and is the
 * only PII source used when `--no-llm` is set.
 */
export function classifyPii(columnName: string): PiiClassification | undefined {
  const normalized = toSnakeCase(columnName);
  if (normalized.length === 0) return undefined;
  if (isExcluded(normalized)) return undefined;

  const exact = exactRule(normalized);
  if (exact) return ruleResult(exact);

  const variants = buildVariants(normalized);
  for (const variant of variants) {
    if (variant === normalized || isExcluded(variant)) continue;
    const match = exactRule(variant) ?? suffixRule(variant);
    if (match) return ruleResult(match);
  }

  const suffix = suffixRule(normalized);
  return suffix ? ruleResult(suffix) : undefined;
}

/**
 * Propagate PII across dbt/Snowflake column-level lineage. Masked or hashed
 * outputs intentionally stop propagation.
 */
export function propagateLineagePii(ir: SchemaIR): number {
  const tables = new Map(
    ir.tables.map((table) => [`${table.schema}.${table.name}`, table]),
  );
  let propagated = 0;
  const maxPasses = Math.max(1, ir.tables.length);

  for (let pass = 0; pass < maxPasses; pass += 1) {
    let changed = false;
    for (const table of ir.tables) {
      for (const edge of table.lineage ?? []) {
        if (!edge.upstream.column || !edge.downstream.column) continue;
        const upstreamTable = tables.get(edge.upstream.entity);
        const downstreamTable = tables.get(edge.downstream.entity);
        if (!upstreamTable || !downstreamTable) continue;
        const upstreamColumn = upstreamTable.columns.find(
          (column) => column.name === edge.upstream.column,
        );
        const downstreamColumn = downstreamTable.columns.find(
          (column) => column.name === edge.downstream.column,
        );
        if (!upstreamColumn?.pii || downstreamColumn?.pii) continue;
        if (isMaskedColumn(downstreamColumn?.name ?? "")) continue;
        if (!downstreamColumn) continue;
        downstreamColumn.pii = {
          ...upstreamColumn.pii,
          source: "rule",
          classified: false,
        };
        propagated += 1;
        changed = true;
      }
    }
    if (!changed) break;
  }

  return propagated;
}

export function classifyIrPii(ir: SchemaIR): number {
  let classified = 0;
  for (const table of ir.tables) {
    for (const column of table.columns) {
      if (column.pii) continue;
      const pii = classifyPii(column.name);
      if (!pii) continue;
      column.pii = pii;
      classified += 1;
    }
  }
  return classified;
}

function exactRule(normalized: string): PiiCategory | undefined {
  for (const rule of EXACT_RULES) {
    if (rule.names.includes(normalized)) return rule.category;
  }
  return undefined;
}

function suffixRule(normalized: string): PiiCategory | undefined {
  for (const rule of PATTERN_RULES) {
    if (rule.suffixes.some((suffix) => normalized.endsWith(suffix))) return rule.category;
  }
  return undefined;
}

function buildVariants(normalized: string): string[] {
  const variants = new Set<string>([normalized]);

  for (const prefix of STRIP_PREFIXES) {
    const prefixWithSeparator = `${prefix}_`;
    if (normalized.startsWith(prefixWithSeparator)) {
      variants.add(normalized.slice(prefixWithSeparator.length));
    }
  }

  for (const value of [...variants]) {
    for (const suffix of STRIP_SUFFIXES) {
      if (value.endsWith(suffix)) variants.add(value.slice(0, -suffix.length));
    }
  }

  return [...variants];
}

function isExcluded(normalized: string): boolean {
  if (EXCLUSION_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  if (EXCLUSION_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true;

  // These are metadata about a PII field, not the PII itself.
  if (/(^|_)(verified|verification|count|enabled|disabled|preference|notification|template|provider|domain)(_|$)/.test(normalized)) {
    return true;
  }

  // "address" suffix matches real PII, but not these non-personal addresses.
  if (/(website|web|url|wallet|contract|network)_address$/.test(normalized)) return true;

  return false;
}

function isMaskedColumn(name: string): boolean {
  return /(^|_)(hash|hashed|sha256|md5|mask|masked|token|tokenized|anonymized|pseudonymized)(_|$)/i.test(
    name,
  );
}

function ruleResult(category: PiiCategory): PiiClassification {
  return {
    category,
    confidence: "high",
    source: "rule",
    classified: false,
  };
}
