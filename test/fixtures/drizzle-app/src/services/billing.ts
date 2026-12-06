import { db } from "../db";
import { organizations, users } from "../db/schema";

export async function loadBillingContext(organizationId: string) {
  const [organization] = await db
    .select({
      id: organizations.id,
      planTier: organizations.planTier,
      billingEmail: organizations.billingEmail,
    })
    .from(organizations);

  const members = await db
    .select({ email: users.email, phoneNumber: users.phoneNumber })
    .from(users);

  return { organization, members, organizationId };
}
