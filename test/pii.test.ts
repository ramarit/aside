import { describe, expect, it } from "vitest";
import { classifyPii } from "../src/enrich/pii.js";
import type { SchemaIR } from "../src/ir/types.js";

describe("deterministic PII rules", () => {
  it.each([
    ["email", "email"],
    ["email_address", "email"],
    ["billingEmail", "email"],
    ["phone_number", "phone"],
    ["whatsapp", "phone"],
    ["first_name", "name"],
    ["full_name", "name"],
    ["street_address", "address"],
    ["postal_code", "address"],
    ["date_of_birth", "dob"],
    ["ssn", "gov_id"],
    ["passport_number", "gov_id"],
    ["iban", "financial"],
    ["card_last4", "financial"],
    ["ip_address", "ip_or_device"],
    ["user_agent", "ip_or_device"],
    ["password_hash", "credential"],
    ["api_key", "credential"],
    ["patient_id", "health"],
    ["diagnosis", "health"],
  ])("classifies %s as %s", (column, category) => {
    expect(classifyPii(column)).toMatchObject({
      category,
      confidence: "high",
      source: "rule",
      classified: false,
    });
  });

  it.each([
    "has_email_verified",
    "phone_verified_at",
    "is_admin",
    "email_count",
    "email_domain",
    "email_template",
    "phone_verified",
    "password_updated_at",
    "website_address",
    "created_at",
    "organization_id",
    "plan_tier",
    "name",
    "status",
  ])("does not flag obvious non-PII column %s", (column) => {
    expect(classifyPii(column)).toBeUndefined();
  });

  it("strips common prefixes and suffixes before matching", () => {
    expect(classifyPii("customer_phone_number")?.category).toBe("phone");
    expect(classifyPii("phone_number_hash")?.category).toBe("phone");
    expect(classifyPii("billing_email_encrypted")?.category).toBe("email");
  });

  it("does not overwrite an existing classification", async () => {
    const { classifyIrPii } = await import("../src/enrich/pii.js");
    const ir: SchemaIR = {
      version: "1.0",
      generatedAt: new Date().toISOString(),
      sources: ["prisma"],
      enums: [],
      tables: [
        {
          name: "users",
          schema: "public",
          kind: "table" as const,
          sourceType: "prisma" as const,
          sourceFile: "schema.prisma",
          columns: [
            {
              name: "email",
              type: "text",
              nullable: false,
              isPrimaryKey: false,
              isUnique: false,
              pii: {
                category: "other_pii" as const,
                confidence: "high" as const,
                source: "manual" as const,
                classified: true,
              },
            },
          ],
          foreignKeys: [],
          indexes: [],
          codeReferences: [],
        },
      ],
    };
    const count = classifyIrPii(ir);
    expect(count).toBe(0);
    expect(ir.tables[0]!.columns[0]!.pii?.category).toBe("other_pii");
  });
});
