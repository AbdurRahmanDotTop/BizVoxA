import { createServiceClient } from '@/lib/supabase/service';
import {
  DEFAULT_PLATFORM_SCHEDULE_CONFIG,
  PLATFORM_SCHEDULE_SETTINGS_KEY,
  PlatformScheduleConfigSchema,
  type PlatformScheduleConfig,
} from './platform-schedule';

export async function loadPlatformScheduleConfig(): Promise<PlatformScheduleConfig> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return DEFAULT_PLATFORM_SCHEDULE_CONFIG;
  }
  try {
    const admin = createServiceClient();
    const { data } = await admin
      .from('platform_settings')
      .select('value_json')
      .eq('key', PLATFORM_SCHEDULE_SETTINGS_KEY)
      .maybeSingle();
    if (!data?.value_json) return DEFAULT_PLATFORM_SCHEDULE_CONFIG;
    const parsed = PlatformScheduleConfigSchema.safeParse(data.value_json);
    return parsed.success ? parsed.data : DEFAULT_PLATFORM_SCHEDULE_CONFIG;
  } catch {
    return DEFAULT_PLATFORM_SCHEDULE_CONFIG;
  }
}
