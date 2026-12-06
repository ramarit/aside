import { prisma } from "../db";

export async function listUsers() {
  return prisma.user.findMany({
    select: { id: true, email: true, organizationId: true, phoneNumber: true },
  });
}

export async function updateBillingEmail(organizationId: string, billingEmail: string) {
  return prisma.organization.update({
    where: { id: organizationId },
    data: { billingEmail },
  });
}
