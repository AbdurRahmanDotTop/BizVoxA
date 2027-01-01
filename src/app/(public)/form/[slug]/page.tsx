import type { Metadata } from 'next';
import Link from 'next/link';
import { createServiceClient } from '@/lib/supabase/service';
import { DynamicContactFormRenderer } from '@/components/contacts/dynamic-contact-form-renderer';
import { parseAppearance, parseFields } from '@/lib/contacts/public-forms';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const admin = createServiceClient();
  const { data: form } = await admin
    .from('contact_forms')
    .select('name, appearance_json')
    .eq('slug', slug.toLowerCase())
    .eq('is_active', true)
    .maybeSingle();

  const appearance = parseAppearance(form?.appearance_json);
  return {
    title: form ? appearance.title || form.name : 'Contact Form',
    description: appearance.subtitle || 'Submit your contact details directly.',
  };
}

export default async function PublicTenantContactFormPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const admin = createServiceClient();
  const { data: form } = await admin
    .from('contact_forms')
    .select('id, tenant_id, name, slug, is_active, fields_json, appearance_json')
    .eq('slug', slug.toLowerCase())
    .maybeSingle();

  if (!form || !form.is_active) {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <h1 className="text-2xl font-extrabold text-[#101828]">Form Unavailable</h1>
        <p className="mt-2 text-sm text-[#475467]">
          This public contact form link is inactive or does not exist.
        </p>
        <Link
          href="/"
          className="mt-6 inline-flex rounded-lg bg-[#006B5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#00584B]"
        >
          Back to Home
        </Link>
      </div>
    );
  }

  const { data: tenant } = await admin
    .from('tenants')
    .select('name, status')
    .eq('id', form.tenant_id)
    .maybeSingle();

  if (!tenant || tenant.status === 'archived' || tenant.status === 'suspended') {
    return (
      <div className="mx-auto max-w-lg px-4 py-20 text-center">
        <h1 className="text-2xl font-extrabold text-[#101828]">Workspace Unavailable</h1>
        <p className="mt-2 text-sm text-[#475467]">
          This business form is temporarily unavailable.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
      <DynamicContactFormRenderer
        slug={form.slug}
        tenantName={tenant.name}
        fields={parseFields(form.fields_json)}
        appearance={parseAppearance(form.appearance_json)}
        mode="live"
      />
    </div>
  );
}
