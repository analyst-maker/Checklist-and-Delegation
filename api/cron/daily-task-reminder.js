import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL = (
  process.env.VITE_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  'https://uwadrffhnvbckybjxunn.supabase.co'
)
  .trim()
  .replace(/\/rest\/v1\/?$/, '')
  .replace(/\/$/, '');

const SUPABASE_KEY = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  ''
).trim();

const DEFAULT_DAILY_TEMPLATE = `🔔 DAILY TASK REMINDER

🙋‍♂️ Dear: $(Name)
🔑 Password: $(Password)

📊 Task Summary:
⏳ Pending: $(Pending)
🗓️ Today’s Tasks: $(Today Tasks)
📋 Director Delegation Pending: $(Director Delegation Pending)

👉 https://checklist-and-delegation-lilac.vercel.app/login

Please use the above link for all checklist submissions and complete today’s tasks on time.

Best regards,
🏢 Skyler World.`;

const isEmpty = (v) => v === null || v === undefined || String(v).trim() === '';

const formatPhoneNumber = (phone) => {
  if (!phone) return '';
  let digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return '91' + digits;
  if (digits.startsWith('0') && digits.length === 11) return '91' + digits.substring(1);
  return digits;
};

const getISTDateInfo = () => {
  const now = new Date();
  const istStr = now.toLocaleString('en-CA', { timeZone: 'Asia/Kolkata', hour12: false });
  // en-CA gives YYYY-MM-DD, HH:MM:SS
  const isoDate = istStr.split(',')[0].trim(); // YYYY-MM-DD
  const [y, m, d] = isoDate.split('-');
  const ddmmyyyy = `${d}/${m}/${y}`;
  return { isoDate, ddmmyyyy };
};

const parseDateOnly = (str) => {
  if (!str) return null;
  const clean = String(str).trim().split(' ')[0].split('T')[0];
  if (clean.includes('/')) {
    const p = clean.split('/');
    if (p.length === 3) {
      return p[0].length === 4
        ? new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]))
        : new Date(Number(p[2]), Number(p[1]) - 1, Number(p[0]));
    }
  }
  if (clean.includes('-')) {
    const p = clean.split('-');
    if (p.length === 3) {
      return p[0].length === 4
        ? new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]))
        : new Date(Number(p[2]), Number(p[1]) - 1, Number(p[0]));
    }
  }
  return null;
};

async function fetchAllRows(supabase, table, selectCols) {
  let all = [];
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select(selectCols)
      .range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all = all.concat(data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

export default async function handler(req, res) {
  if (!SUPABASE_KEY) {
    return res.status(500).json({ ok: false, error: 'Missing Supabase key in environment' });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
  const { isoDate, ddmmyyyy } = getISTDateInfo();
  const todayObj = parseDateOnly(ddmmyyyy);
  const forceRun = req.query?.force === 'true';

  try {
    // 1. Load WhatsApp settings
    const { data: settingsRows, error: settingsErr } = await supabase
      .from('whatsapp_settings')
      .select('*');
    if (settingsErr) throw settingsErr;

    const defaultRow = settingsRows?.find((r) => r.id === 'default');
    const maytapiRow = settingsRows?.find((r) => r.id === 'maytapi');
    const aisensyRow = settingsRows?.find((r) => r.id === 'aisensy');
    const dailyRow = settingsRows?.find((r) => r.id === 'daily_reminder');

    if (dailyRow && dailyRow.enabled === false && !forceRun) {
      return res.status(200).json({ ok: true, skipped: true, reason: 'daily_reminder disabled' });
    }
    if (defaultRow && defaultRow.enabled === false && !forceRun) {
      return res.status(200).json({ ok: true, skipped: true, reason: 'whatsapp_settings disabled' });
    }

    const provider =
      defaultRow?.product_id === 'aisensy' || defaultRow?.product_id === 'maytapi'
        ? defaultRow.product_id
        : 'aisensy';

    const aisensyApiKey = String(aisensyRow?.token || '').trim();
    const aisensyCampaignName = String(
      dailyRow?.product_id || aisensyRow?.product_id || 'daily_task_reminder'
    ).trim();
    const aisensyApiUrl = String(
      aisensyRow?.api_url || 'https://backend.aisensy.com/campaign/t1/api/v2'
    ).trim();

    const maytapiProductId = String(maytapiRow?.product_id || defaultRow?.product_id || '').trim();
    const maytapiPhoneId = String(maytapiRow?.phone_id || defaultRow?.phone_id || '').trim();
    const maytapiToken = String(maytapiRow?.token || defaultRow?.token || '').trim();
    const maytapiApiUrl = String(maytapiRow?.api_url || 'https://api.maytapi.com/api').trim();

    const templateStr = dailyRow?.template || DEFAULT_DAILY_TEMPLATE;

    // 2. Load already-sent users for today so cron never double-sends
    let alreadySentSet = new Set();
    if (!forceRun) {
      const { data: sentToday } = await supabase
        .from('daily_task_reminder_logs')
        .select('recipient_name')
        .eq('sent_date', isoDate)
        .eq('status', 'sent');
      alreadySentSet = new Set(
        (sentToday || []).map((r) => String(r.recipient_name || '').trim().toLowerCase())
      );
    }

    // 3. Load Whatsapp users, Checklist tasks, and Delegation tasks
    const [users, checklistRows, delegationRows] = await Promise.all([
      fetchAllRows(supabase, 'Whatsapp', 'Username, password, Role, Number'),
      fetchAllRows(supabase, 'Checklist', '"Task ID", Name, "Task Start Date", Actual'),
      fetchAllRows(supabase, 'Delegation', '"Task ID", Name, "Given By", Actual'),
    ]);

    // Aggregate Checklist stats per user (up to today)
    const checklistStats = new Map();
    for (const r of checklistRows) {
      const nameKey = String(r['Name'] || '').trim().toLowerCase();
      if (!nameKey) continue;
      const startDate = parseDateOnly(r['Task Start Date']);
      if (!startDate || startDate > todayObj) continue; // Only tasks up to today

      if (!checklistStats.has(nameKey)) {
        checklistStats.set(nameKey, { total: 0, pending: 0, today: 0 });
      }
      const stat = checklistStats.get(nameKey);
      stat.total += 1;
      const isPending = isEmpty(r['Actual']);
      if (isPending) stat.pending += 1;
      if (startDate.getTime() === todayObj.getTime()) {
        stat.today += 1;
      }
    }

    // Aggregate Director Delegation pending count per user
    const directorDelegationPending = new Map();
    for (const r of delegationRows) {
      const nameKey = String(r['Name'] || '').trim().toLowerCase();
      const givenBy = String(r['Given By'] || '').trim().toLowerCase();
      if (!nameKey || !isEmpty(r['Actual'])) continue;
      if (givenBy.includes('director')) {
        directorDelegationPending.set(
          nameKey,
          (directorDelegationPending.get(nameKey) || 0) + 1
        );
      }
    }

    const results = [];

    for (const u of users) {
      const username = String(u['Username'] || '').trim();
      const nameKey = username.toLowerCase();
      const role = String(u['Role'] || '').trim().toLowerCase();
      const password = String(u['password'] || '').trim();
      const phone = formatPhoneNumber(u['Number']);

      if (!username || nameKey === 'admin') continue;
      if (['inactive', 'in active', 'in-active', 'deleted'].includes(role)) continue;
      if (!phone || phone.length < 10) continue;
      if (alreadySentSet.has(nameKey)) continue;

      const cStat = checklistStats.get(nameKey) || { total: 0, pending: 0, today: 0 };
      const dirDelPending = directorDelegationPending.get(nameKey) || 0;

      // Skip users with 0 pending and 0 today tasks and 0 director delegation pending
      if (cStat.pending === 0 && cStat.today === 0 && dirDelPending === 0) continue;

      const message = templateStr
        .replace(/\$\(Name\)/g, username)
        .replace(/\$\(Password\)/g, password)
        .replace(/\$\(Total Tasks\)/g, String(cStat.total))
        .replace(/\$\(Pending\)/g, String(cStat.pending))
        .replace(/\$\(Today Tasks\)/g, String(cStat.today))
        .replace(/\$\(Director Delegation Pending\)/g, String(dirDelPending));

      let status = 'failed';
      let responseJson = null;
      let errorMsg = null;

      try {
        if (provider === 'aisensy') {
          const payload = {
            apiKey: aisensyApiKey,
            campaignName: aisensyCampaignName,
            destination: phone,
            userName: username,
            templateParams: [
              username,
              password,
              String(cStat.pending),
              String(cStat.today),
              String(dirDelPending),
            ],
            source: 'skyler_daily_reminder',
          };
          const resp = await fetch(aisensyApiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          responseJson = await resp.json().catch(() => ({}));
          if (resp.ok && responseJson?.success !== 'false' && responseJson?.status !== 'error') {
            status = 'sent';
          } else {
            errorMsg = responseJson?.message || responseJson?.error || `HTTP ${resp.status}`;
          }
        } else {
          const endpoint = `${maytapiApiUrl.replace(/\/$/, '')}/${maytapiProductId}/${maytapiPhoneId}/sendMessage`;
          const resp = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-maytapi-key': maytapiToken,
            },
            body: JSON.stringify({
              to_number: phone,
              type: 'text',
              message,
            }),
          });
          responseJson = await resp.json().catch(() => ({}));
          if (resp.ok && responseJson?.success) {
            status = 'sent';
          } else {
            errorMsg = responseJson?.message || `HTTP ${resp.status}`;
          }
        }
      } catch (sendErr) {
        errorMsg = sendErr.message || String(sendErr);
      }

      // Log to daily_task_reminder_logs
      await supabase.from('daily_task_reminder_logs').upsert(
        {
          sent_date: isoDate,
          recipient_name: username,
          recipient_phone: phone,
          total_tasks: cStat.total,
          checklist_pending: cStat.pending,
          checklist_today: cStat.today,
          director_delegation_pending: dirDelPending,
          message,
          provider: provider === 'aisensy' ? 'AiSensy' : 'Maytapi',
          campaign_name: provider === 'aisensy' ? aisensyCampaignName : 'Maytapi Text',
          status,
          response: responseJson,
          error: errorMsg,
        },
        { onConflict: 'sent_date,recipient_name' }
      );

      // Also log to whatsapp_logs for unified log visibility
      await supabase.from('whatsapp_logs').insert({
        task_id: `DAILY-${isoDate}`,
        recipient_name: username,
        recipient_phone: phone,
        allocated_by: 'Daily 10:30 AM Reminder',
        message,
        status,
        response: responseJson,
        error: errorMsg,
      });

      results.push({ username, phone, status, error: errorMsg });
    }

    return res.status(200).json({
      ok: true,
      date: isoDate,
      provider,
      processed: results.length,
      sent: results.filter((r) => r.status === 'sent').length,
      failed: results.filter((r) => r.status === 'failed').length,
      results,
    });
  } catch (err) {
    console.error('Daily task reminder cron error:', err);
    return res.status(500).json({ ok: false, error: err.message || String(err) });
  }
}
