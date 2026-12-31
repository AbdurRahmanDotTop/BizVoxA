import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { requirePermission } from '@/lib/tenancy/context';
import { requireFeature } from '@/lib/billing/feature-access';
import { toErrorResponse } from '@/lib/auth/account';
import { createServiceClient } from '@/lib/supabase/service';

const CreateClientWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/, 'Slug must be 3-64 lowercase letters, digits, or hyphens'),
});

export async function GET() {
  try {
    const ctx = await requirePermission('agency:manage');
    await requireFeature('agency_workspaces', ctx.tenantId);
    const admin = createServiceClient();
    const { data: agencyTenant } = await admin
      .from('tenants')
      .select('id, is_agency')
      .eq('id', ctx.tenantId)
      .maybeSingle();

    if (!agencyTenant?.is_agency) {
      return NextResponse.json({ data: [], isAgencyEnabled: false });
    }

    const { data: links, error } = await admin
      .from('agency_client_links')
      .select('client_tenant_id, created_at')
      .eq('agency_tenant_id', ctx.tenantId)
      .order('created_at', { ascending: false });

    if (error) return NextResponse.json({ error: 'Could not load client links' }, { status: 500 });
    const clientIds = (links ?? []).map((l) => l.client_tenant_id);
    if (clientIds.length === 0) return NextResponse.json({ data: [], isAgencyEnabled: true });

    const { data: clients, error: clientsErr } = await admin
      .from('tenants')
      .select('id, name, slug, status, created_at')
      .in('id', clientIds);

    if (clientsErr) return NextResponse.json({ error: 'Could not load client workspaces' }, { status: 500 });
    return NextResponse.json({ data: clients ?? [], isAgencyEnabled: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requirePermission('agency:manage');
    await requireFeature('agency_workspaces', ctx.tenantId);
    const parsed = CreateClientWorkspaceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid client workspace payload', issues: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const admin = createServiceClient();
    const { data: agencyTenant } = await admin
      .from('tenants')
      .select('id, is_agency')
      .eq('id', ctx.tenantId)
      .maybeSingle();

    if (!agencyTenant?.is_agency) {
      return NextResponse.json({ error: 'Agency workspace entitlement is not enabled on this tenant.' }, { status: 403 });
    }

    const { data: clientTenant, error: tenantErr } = await admin
      .from('tenants')
      .insert({
        name: parsed.data.name,
        slug: parsed.data.slug,
        status: 'active',
        is_agency: false,
        parent_agency_tenant_id: ctx.tenantId,
      })
      .select('id, name, slug, status, created_at')
      .single();

    if (tenantErr || !clientTenant) {
      if (tenantErr?.code === '23505') {
        return NextResponse.json({ error: 'That workspace slug is already taken.' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Could not provision client workspace' }, { status: 500 });
    }

    const { error: linkErr } = await admin.from('agency_client_links').insert({
      agency_tenant_id: ctx.tenantId,
      client_tenant_id: clientTenant.id,
    });

    if (linkErr) {
      await admin.from('tenants').delete().eq('id', clientTenant.id);
      return NextResponse.json({ error: 'Could not link client workspace' }, { status: 500 });
    }

    await admin.from('audit_logs').insert({
      tenant_id: ctx.tenantId,
      actor_user_id: ctx.userId,
      action: 'agency.client_provisioned',
      target_type: 'tenant',
      target_id: clientTenant.id,
      metadata: { slug: clientTenant.slug },
    });

    return NextResponse.json({ data: clientTenant }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
