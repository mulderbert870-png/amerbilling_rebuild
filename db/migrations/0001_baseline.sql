-- Baseline: the database exactly as the current Matrix app uses it (39 tables, no data).
-- Generated from the existing app's SQL files with all of its changes up to August 2026 applied.
--
-- A new, empty database runs this file. The live database already has these tables, so there it is
-- only recorded as done: `npm run db:baseline`. Do not edit it; add a new migration instead.

SET LOCAL check_function_bodies = false;

--
--

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

--
-- Name: app_current_user_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.app_current_user_id() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$
  SELECT NULLIF(BTRIM(COALESCE(current_setting('app.current_user_id', true), '')), '')::uuid;
$$;

--
-- Name: auto_confirm_user_email(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.auto_confirm_user_email(user_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  -- No external identity catalog: confirmation is application-managed.
  NULL;
END;
$$;

--
-- Name: create_audit_log(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_audit_log() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
  audit_clinic_id UUID;
  actor_id UUID;
BEGIN
  actor_id := COALESCE(
    public.app_current_user_id(),
    (SELECT id FROM public.users WHERE role = 'super_admin' ORDER BY created_at LIMIT 1)
  );
  IF TG_TABLE_NAME = 'providers' THEN
    IF TG_OP = 'INSERT' THEN audit_clinic_id := (NEW.clinic_ids)[1];
    ELSIF TG_OP = 'UPDATE' THEN audit_clinic_id := (NEW.clinic_ids)[1];
    ELSIF TG_OP = 'DELETE' THEN audit_clinic_id := (OLD.clinic_ids)[1];
    END IF;
  ELSE
    IF TG_OP = 'INSERT' THEN audit_clinic_id := NEW.clinic_id;
    ELSIF TG_OP = 'UPDATE' THEN audit_clinic_id := NEW.clinic_id;
    ELSIF TG_OP = 'DELETE' THEN audit_clinic_id := OLD.clinic_id;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO audit_logs (user_id, clinic_id, action, table_name, record_id, new_values)
    VALUES (actor_id, audit_clinic_id, 'INSERT', TG_TABLE_NAME, NEW.id, to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO audit_logs (user_id, clinic_id, action, table_name, record_id, old_values, new_values)
    VALUES (actor_id, audit_clinic_id, 'UPDATE', TG_TABLE_NAME, NEW.id, to_jsonb(OLD), to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO audit_logs (user_id, clinic_id, action, table_name, record_id, old_values)
    VALUES (actor_id, audit_clinic_id, 'DELETE', TG_TABLE_NAME, OLD.id, to_jsonb(OLD));
    RETURN OLD;
  END IF;
END;
$$;

--
-- Name: create_super_admin_profile(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_super_admin_profile(user_id uuid, user_email text, user_full_name text DEFAULT 'Super Admin'::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO users (id, email, full_name, role, clinic_ids, highlight_color)
  VALUES (
    user_id,
    user_email,
    user_full_name,
    'super_admin',
    ARRAY[]::UUID[],
    '#dc2626' -- Red highlight color for super admin
  )
  ON CONFLICT (id) DO UPDATE SET
    role = 'super_admin',
    email = user_email,
    full_name = user_full_name;
END;
$$;

--
-- Name: current_user_clinic_ids(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.current_user_clinic_ids() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
  SELECT COALESCE(clinic_ids, '{}') FROM users WHERE id = public.app_current_user_id() LIMIT 1;
$$;

--
-- Name: current_user_is_admin_or_super(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.current_user_is_admin_or_super() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM users WHERE id = public.app_current_user_id() AND role IN ('admin', 'super_admin')
  );
$$;

--
-- Name: current_user_provider_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.current_user_provider_id() RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT p.id FROM public.providers p
  INNER JOIN public.users u ON lower(trim(u.email)) = lower(trim(p.email))
  WHERE u.id = public.app_current_user_id()
  LIMIT 1
$$;

--
-- Name: FUNCTION current_user_provider_id(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.current_user_provider_id() IS 'Returns provider id for the signed-in public.users row (app.current_user_id), matched to providers by email.';

--
-- Name: ensure_provider_for_provider_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ensure_provider_for_provider_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
  p_id UUID;
  fname TEXT;
  lname TEXT;
BEGIN
  IF NEW.role <> 'provider' THEN
    RETURN NEW;
  END IF;

  SELECT id INTO p_id
  FROM public.providers
  WHERE email = NEW.email
  LIMIT 1;

  IF p_id IS NULL THEN
    fname := COALESCE(TRIM(SPLIT_PART(COALESCE(NEW.full_name, '') || ' ', ' ', 1)), 'User');
    lname := COALESCE(NULLIF(TRIM(SUBSTRING(COALESCE(NEW.full_name, '') FROM POSITION(' ' IN COALESCE(NEW.full_name, '') || ' ') + 1)), ''), '-');
    INSERT INTO public.providers (email, first_name, last_name, clinic_ids)
    VALUES (NEW.email, fname, lname, ARRAY[]::UUID[]);
  END IF;

  RETURN NEW;
END;
$$;

--
-- Name: handle_new_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  -- User rows are created by the application (Express). Retain trigger signature for compatibility.
  RETURN NEW;
END;
$$;

--
-- Name: is_super_admin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_super_admin() RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    AS $$
DECLARE
  user_role TEXT;
BEGIN
  -- SECURITY DEFINER allows this function to bypass RLS
  -- We query the users table directly without RLS restrictions
  SELECT role INTO user_role
  FROM users
  WHERE id = public.app_current_user_id()
  LIMIT 1;
  
  RETURN COALESCE(user_role = 'super_admin', false);
END;
$$;

--
-- Name: record_provider_login(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_provider_login() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  pid UUID;
BEGIN
  pid := current_user_provider_id();
  IF pid IS NOT NULL THEN
    INSERT INTO provider_logins (provider_id, logged_at)
    VALUES (pid, NOW());
  END IF;
END;
$$;

--
-- Name: FUNCTION record_provider_login(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.record_provider_login() IS 'Inserts one row into provider_logins for the signed-in user when linked to a provider by email. Call on sign-in if you use this RPC.';

--
-- Name: update_cell_comments_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_cell_comments_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_column_locks_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_column_locks_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_is_lock_accounts_receivable_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_is_lock_accounts_receivable_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_is_lock_billing_todo_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_is_lock_billing_todo_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_is_lock_patients_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_is_lock_patients_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_is_lock_providers_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_is_lock_providers_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_private_patient_claims_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_private_patient_claims_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_provider_schedules_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_provider_schedules_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_provider_sheet_rows_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_provider_sheet_rows_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: update_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

--
-- Name: user_exists(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.user_exists(user_id uuid) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    AS $$
DECLARE
  user_count INTEGER;
BEGIN
  -- SECURITY DEFINER allows this function to bypass RLS
  -- We query the users table directly without RLS restrictions
  SELECT COUNT(*) INTO user_count
  FROM users
  WHERE id = user_id;
  
  RETURN user_count > 0;
END;
$$;

--
-- Name: accounts_receivables; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.accounts_receivables (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid,
    ar_id text,
    name text,
    date_of_service date,
    amount numeric(10,2),
    date_recorded date,
    type text,
    notes text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    payroll smallint DEFAULT 1 NOT NULL,
    ar_year smallint NOT NULL,
    ar_month smallint NOT NULL,
    provider_id uuid,
    CONSTRAINT accounts_receivables_payroll_check CHECK ((payroll = ANY (ARRAY[1, 2]))),
    CONSTRAINT accounts_receivables_type_check CHECK ((type = ANY (ARRAY['Patient'::text, 'Insurance'::text, 'Admin'::text])))
);

--
-- Name: ar_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ar_backups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    version integer NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL,
    file_path text NOT NULL
);

--
-- Name: audit_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    clinic_id uuid,
    action text NOT NULL,
    table_name text NOT NULL,
    record_id uuid NOT NULL,
    old_values jsonb,
    new_values jsonb,
    created_at timestamp(6) with time zone DEFAULT now()
);

--
-- Name: billing_codes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text NOT NULL,
    description text,
    color text DEFAULT '#3b82f6'::text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    text_color text DEFAULT '#000000'::text NOT NULL
);

--
-- Name: COLUMN billing_codes.text_color; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.billing_codes.text_color IS 'Text color (hex) for the billing code label when shown on the background color';

--
-- Name: billing_todo_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.billing_todo_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    updated_by uuid,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL,
    updated_at timestamp(6) with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE billing_todo_notes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.billing_todo_notes IS 'Clinic-wide notepad shown on the Billing To-Do "Notes" tab. Stores freeform HTML (bold/italic).';

--
-- Name: cell_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cell_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    sheet_type text NOT NULL,
    row_id text NOT NULL,
    column_key text NOT NULL,
    comment text DEFAULT ''::text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    resolved boolean DEFAULT false NOT NULL
);

--
-- Name: cell_highlights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cell_highlights (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    sheet_type text NOT NULL,
    row_id text NOT NULL,
    column_key text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    user_id uuid,
    highlight_color text
);

--
-- Name: COLUMN cell_highlights.user_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.cell_highlights.user_id IS 'User who added the highlight';

--
-- Name: COLUMN cell_highlights.highlight_color; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.cell_highlights.highlight_color IS 'Highlight color of that user at time of highlight (hex e.g. #eab308)';

--
-- Name: clinic_addresses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clinic_addresses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    line_index integer NOT NULL,
    address text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    CONSTRAINT clinic_addresses_line_index_check CHECK (((line_index >= 1) AND (line_index <= 6)))
);

--
-- Name: clinic_invoice_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clinic_invoice_notes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    month smallint NOT NULL,
    year smallint NOT NULL,
    note text,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL,
    updated_at timestamp(6) with time zone DEFAULT now() NOT NULL,
    additional_fee numeric(12,2) DEFAULT 0 NOT NULL,
    CONSTRAINT clinic_invoice_notes_month_check CHECK (((month >= 1) AND (month <= 12)))
);

--
-- Name: TABLE clinic_invoice_notes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.clinic_invoice_notes IS 'Notes for clinic invoices, one per clinic per month; super admin only.';

--
-- Name: COLUMN clinic_invoice_notes.additional_fee; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinic_invoice_notes.additional_fee IS 'Optional additional fee for this clinic for the invoice month; included in Total and in PDF notes when non-zero.';

--
-- Name: clinics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.clinics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    phone text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    fax text,
    npi text,
    ein text,
    payroll smallint DEFAULT 1 NOT NULL,
    invoice_rate numeric(6,4) DEFAULT NULL::numeric,
    show_copay_coinsurance_columns boolean DEFAULT true NOT NULL,
    paystub_logo_url text,
    paystub_accent_color text,
    invoice_per_provider boolean DEFAULT false NOT NULL,
    CONSTRAINT clinics_payroll_check CHECK ((payroll = ANY (ARRAY[1, 2])))
);

--
-- Name: COLUMN clinics.fax; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.fax IS 'Clinic fax number';

--
-- Name: COLUMN clinics.npi; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.npi IS 'National Provider Identifier for the clinic';

--
-- Name: COLUMN clinics.ein; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.ein IS 'Employer Identification Number';

--
-- Name: COLUMN clinics.invoice_rate; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.invoice_rate IS 'Decimal rate for invoice total (e.g. 0.05 = 5%). Invoice Total = (Ins Pay + Patient Pay + AR) * invoice_rate. Set in Clinic Management.';

--
-- Name: COLUMN clinics.show_copay_coinsurance_columns; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.show_copay_coinsurance_columns IS 'When true, billing sheet (Providers tab) shows Co-pay and Co-Ins columns. When false, both are hidden clinic-wide. Toggled in Clinic Management.';

--
-- Name: COLUMN clinics.paystub_logo_url; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.paystub_logo_url IS 'Optional logo for this clinic''s paystub PDF. Either an https URL or a data: URL. NULL = no logo (the American Medical Billing logo is never used on paystubs).';

--
-- Name: COLUMN clinics.paystub_accent_color; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.paystub_accent_color IS 'Optional accent color (#rrggbb) for the provider-name band and Direct Deposit band on this clinic''s paystub PDF. NULL falls back to the default light blue (#add8e6).';

--
-- Name: COLUMN clinics.invoice_per_provider; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.clinics.invoice_per_provider IS 'When true the monthly invoice breaks the subtotal out per provider using providers.invoice_rate (falling back to clinics.invoice_rate). When false, a single clinic-wide rate is applied as before.';

--
-- Name: column_locks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.column_locks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid,
    provider_id uuid,
    column_name text NOT NULL,
    is_locked boolean DEFAULT true NOT NULL,
    comment text,
    locked_by uuid,
    locked_at timestamp(6) with time zone DEFAULT now(),
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now()
);

--
-- Name: invite_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invite_tokens (
    token uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    temp_password text NOT NULL,
    expires_at timestamp(6) with time zone DEFAULT (now() + '24:00:00'::interval) NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE invite_tokens; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.invite_tokens IS 'One-time tokens for new user sign-in links; read once then deleted.';

--
-- Name: invoice_additional_fee_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_additional_fee_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    month smallint NOT NULL,
    year smallint NOT NULL,
    label text DEFAULT 'Additional Fee'::text NOT NULL,
    amount numeric(12,2) DEFAULT 0 NOT NULL,
    sort_order bigint DEFAULT (EXTRACT(epoch FROM now()))::bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invoice_additional_fee_lines_month_check CHECK (((month >= 1) AND (month <= 12))),
    CONSTRAINT invoice_additional_fee_lines_year_check CHECK ((year >= 2000))
);

--
-- Name: TABLE invoice_additional_fee_lines; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.invoice_additional_fee_lines IS 'One row per additional-fee line on a monthly clinic invoice. Each has its own label and amount; users can add, edit, and delete lines independently.';

--
-- Name: invoice_provider_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_provider_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    invoice_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    insurance_payment_total numeric(12,2) DEFAULT 0 NOT NULL,
    patient_payment_total numeric(12,2) DEFAULT 0 NOT NULL,
    accounts_receivable_total numeric(12,2) DEFAULT 0 NOT NULL,
    subtotal numeric(12,2) DEFAULT 0 NOT NULL,
    invoice_rate numeric(6,4) DEFAULT 0 NOT NULL,
    invoice_total numeric(12,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE invoice_provider_lines; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.invoice_provider_lines IS 'Per-provider breakdown of a monthly invoice. Populated only when the clinic''s invoice_per_provider = true. Recomputed alongside invoices.invoice_total.';

--
-- Name: invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    month smallint NOT NULL,
    year smallint NOT NULL,
    insurance_payment_total numeric(12,2) DEFAULT 0 NOT NULL,
    patient_payment_total numeric(12,2) DEFAULT 0 NOT NULL,
    accounts_receivable_total numeric(12,2) DEFAULT 0 NOT NULL,
    additional_fee numeric(12,2) DEFAULT 0 NOT NULL,
    subtotal numeric(12,2) DEFAULT 0 NOT NULL,
    invoice_rate numeric(6,4),
    invoice_total numeric(12,2) DEFAULT 0 NOT NULL,
    payment_date date,
    due_date date,
    note text,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invoices_month_check CHECK (((month >= 1) AND (month <= 12))),
    CONSTRAINT invoices_year_check CHECK ((year >= 2000))
);

--
-- Name: TABLE invoices; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.invoices IS 'Pre-computed invoice summary per clinic per month. Refreshed on provider sheet save. payment_date and due_date are manually editable and preserved on recompute.';

--
-- Name: COLUMN invoices.subtotal; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.invoices.subtotal IS 'insurance_payment_total + patient_payment_total + accounts_receivable_total + additional_fee';

--
-- Name: COLUMN invoices.invoice_total; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.invoices.invoice_total IS 'subtotal * invoice_rate (the billing fee owed to American Medical Billing)';

--
-- Name: COLUMN invoices.due_date; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.invoices.due_date IS 'Default = 15th day of the month following the invoice month. Manually editable by super admin.';

--
-- Name: is_lock_accounts_receivable; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.is_lock_accounts_receivable (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    ar_id boolean DEFAULT false NOT NULL,
    name boolean DEFAULT false NOT NULL,
    date_of_service boolean DEFAULT false NOT NULL,
    amount boolean DEFAULT false NOT NULL,
    date_recorded boolean DEFAULT false NOT NULL,
    type boolean DEFAULT false NOT NULL,
    notes boolean DEFAULT false NOT NULL,
    ar_id_comment text,
    name_comment text,
    date_of_service_comment text,
    amount_comment text,
    date_recorded_comment text,
    type_comment text,
    notes_comment text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    month_key text DEFAULT 'legacy'::text NOT NULL,
    whole_sheet_locked boolean DEFAULT false NOT NULL
);

--
-- Name: COLUMN is_lock_accounts_receivable.month_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.is_lock_accounts_receivable.month_key IS 'Matches clinic month key for AR: "YYYY-M" or "YYYY-M-P" when clinic payroll=2. Value "legacy" holds pre-migration locks copied into each month on first open.';

--
-- Name: COLUMN is_lock_accounts_receivable.whole_sheet_locked; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.is_lock_accounts_receivable.whole_sheet_locked IS 'When true and the viewed month/period is in the past, the AR grid is read-only for non-admin bypass (admins use lock control to unlock).';

--
-- Name: is_lock_billing_todo; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.is_lock_billing_todo (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    id_column boolean DEFAULT false NOT NULL,
    status boolean DEFAULT false NOT NULL,
    issue boolean DEFAULT false NOT NULL,
    notes boolean DEFAULT false NOT NULL,
    followup_notes boolean DEFAULT false NOT NULL,
    id_column_comment text,
    status_comment text,
    issue_comment text,
    notes_comment text,
    followup_notes_comment text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now()
);

--
-- Name: is_lock_patients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.is_lock_patients (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    patient_id boolean DEFAULT false NOT NULL,
    first_name boolean DEFAULT false NOT NULL,
    last_name boolean DEFAULT false NOT NULL,
    insurance boolean DEFAULT false NOT NULL,
    copay boolean DEFAULT false NOT NULL,
    coinsurance boolean DEFAULT false NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    patient_id_comment text,
    first_name_comment text,
    last_name_comment text,
    insurance_comment text,
    copay_comment text,
    coinsurance_comment text
);

--
-- Name: is_lock_providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.is_lock_providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    patient_id boolean DEFAULT false NOT NULL,
    first_name boolean DEFAULT false NOT NULL,
    last_initial boolean DEFAULT false NOT NULL,
    insurance boolean DEFAULT false NOT NULL,
    copay boolean DEFAULT false NOT NULL,
    coinsurance boolean DEFAULT false NOT NULL,
    date_of_service boolean DEFAULT false NOT NULL,
    cpt_code boolean DEFAULT false NOT NULL,
    appointment_note_status boolean DEFAULT false NOT NULL,
    claim_status boolean DEFAULT false NOT NULL,
    most_recent_submit_date boolean DEFAULT false NOT NULL,
    ins_pay boolean DEFAULT false NOT NULL,
    ins_pay_date boolean DEFAULT false NOT NULL,
    pt_res boolean DEFAULT false NOT NULL,
    collected_from_pt boolean DEFAULT false NOT NULL,
    pt_pay_status boolean DEFAULT false NOT NULL,
    pt_payment_ar_ref_date boolean DEFAULT false NOT NULL,
    total boolean DEFAULT false NOT NULL,
    notes boolean DEFAULT false NOT NULL,
    patient_id_comment text,
    first_name_comment text,
    last_initial_comment text,
    insurance_comment text,
    copay_comment text,
    coinsurance_comment text,
    date_of_service_comment text,
    cpt_code_comment text,
    appointment_note_status_comment text,
    claim_status_comment text,
    most_recent_submit_date_comment text,
    ins_pay_comment text,
    ins_pay_date_comment text,
    pt_res_comment text,
    collected_from_pt_comment text,
    pt_pay_status_comment text,
    pt_payment_ar_ref_date_comment text,
    total_comment text,
    notes_comment text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    month_key text DEFAULT 'legacy'::text NOT NULL
);

--
-- Name: COLUMN is_lock_providers.provider_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.is_lock_providers.provider_id IS 'Provider sheet whose columns are locked; locks are per provider, not clinic-wide.';

--
-- Name: COLUMN is_lock_providers.month_key; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.is_lock_providers.month_key IS 'Matches provider sheet month key: "YYYY-M" or "YYYY-M-P" when clinic payroll=2. Value "legacy" holds pre-migration locks copied into each month on first open.';

--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title text NOT NULL,
    message text NOT NULL,
    type text DEFAULT 'general'::text NOT NULL,
    icon_type text,
    is_read boolean DEFAULT false,
    created_at timestamp(6) with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    application_id uuid,
    message_id uuid,
    CONSTRAINT notifications_icon_type_check CHECK ((icon_type = ANY (ARRAY['exclamation'::text, 'document'::text, 'bell'::text, 'check'::text, 'warning'::text]))),
    CONSTRAINT notifications_type_check CHECK ((type = ANY (ARRAY['license_expiring'::text, 'license_expired'::text, 'application_update'::text, 'document_approved'::text, 'document_rejected'::text, 'staff_certification_expiring'::text, 'general'::text])))
);

--
-- Name: patients; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.patients (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    patient_id text NOT NULL,
    first_name text,
    last_name text,
    date_of_birth date,
    phone text,
    email text,
    address text,
    insurance text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    subscriber_id text,
    copay text,
    coinsurance text
);

--
-- Name: TABLE patients; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.patients IS 'Co-patients only (shared by all providers in the clinic). Private sheet-only IDs use private_patient_claims + provider_sheet_rows.';

--
-- Name: patients_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.patients_backups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    version integer NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL,
    file_path text NOT NULL
);

--
-- Name: private_patient_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.private_patient_claims (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    patient_id text NOT NULL,
    patient_id_key text GENERATED ALWAYS AS (lower(TRIM(BOTH FROM patient_id))) STORED,
    provider_id uuid NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now()
);

--
-- Name: TABLE private_patient_claims; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.private_patient_claims IS 'Provider-scoped patient IDs not listed in patients; UNIQUE per clinic on normalized patient_id.';

--
-- Name: provider_logins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_logins (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider_id uuid NOT NULL,
    logged_at timestamp(6) with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE provider_logins; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.provider_logins IS 'One row per provider sign-in; used for clinic dashboard Visits count.';

--
-- Name: provider_pay; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_pay (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    year smallint NOT NULL,
    month smallint NOT NULL,
    pay_date text,
    pay_period text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    notes text,
    payroll smallint DEFAULT 1 NOT NULL,
    whole_sheet_locked boolean DEFAULT false NOT NULL,
    CONSTRAINT provider_pay_month_check CHECK (((month >= 1) AND (month <= 12))),
    CONSTRAINT provider_pay_payroll_check CHECK ((payroll = ANY (ARRAY[1, 2])))
);

--
-- Name: COLUMN provider_pay.whole_sheet_locked; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.provider_pay.whole_sheet_locked IS 'When true and the viewed month/period is in the past, the provider pay sheet is read-only until an admin unlocks.';

--
-- Name: provider_pay_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_pay_backups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    version integer NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL,
    file_path text NOT NULL
);

--
-- Name: provider_pay_rows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_pay_rows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider_pay_id uuid NOT NULL,
    row_index smallint NOT NULL,
    description text,
    amount text,
    notes text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now()
);

--
-- Name: provider_schedules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_schedules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    patient_id text,
    patient_name text,
    insurance text,
    copay numeric(10,2),
    coinsurance numeric(5,2),
    date_of_service date,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now()
);

--
-- Name: provider_sheet_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_sheet_backups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sheet_id uuid NOT NULL,
    version integer NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL,
    file_path text NOT NULL
);

--
-- Name: TABLE provider_sheet_backups; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.provider_sheet_backups IS 'Versioned CSV backups of provider_sheet_rows. File stored in Supabase Storage bucket provider-sheet-backups at path {sheet_id}/v{version}.csv';

--
-- Name: provider_sheet_rows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_sheet_rows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sheet_id uuid NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    patient_id text,
    appointment_date text,
    appointment_time text,
    visit_type text,
    notes text,
    billing_code text,
    billing_code_color text,
    cpt_code text,
    cpt_code_color text,
    appointment_status text,
    appointment_status_color text,
    claim_status text,
    claim_status_color text,
    submit_date text,
    insurance_payment text,
    insurance_adjustment text,
    invoice_amount numeric(10,2),
    collected_from_patient text,
    patient_pay_status text,
    patient_pay_status_color text,
    payment_date text,
    payment_date_color text,
    ar_type text,
    ar_amount numeric(10,2),
    ar_date text,
    ar_date_color text,
    ar_notes text,
    provider_payment_amount numeric(10,2),
    provider_payment_date text,
    provider_payment_notes text,
    highlight_color text,
    total text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now()
);

--
-- Name: provider_sheet_save_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_sheet_save_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sheet_kind text DEFAULT 'provider_sheet'::text NOT NULL,
    correlation_id text,
    user_id uuid NOT NULL,
    clinic_id uuid NOT NULL,
    provider_id uuid,
    sheet_id uuid,
    selected_month_key text,
    source text,
    row_count integer,
    lock_wait_ms integer,
    elapsed_ms integer,
    success boolean DEFAULT true NOT NULL,
    error_message text,
    actions jsonb DEFAULT '{}'::jsonb NOT NULL
);

--
-- Name: COLUMN provider_sheet_save_audit.sheet_kind; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.provider_sheet_save_audit.sheet_kind IS 'Which sheet produced this save: provider_sheet | patients | accounts_receivable | billing_todo | provider_pay';

--
-- Name: provider_sheet_tab_leave_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_sheet_tab_leave_backups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sheet_id uuid NOT NULL,
    user_id uuid,
    rows jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE provider_sheet_tab_leave_backups; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.provider_sheet_tab_leave_backups IS 'Auto-backups: snapshots written every time the user leaves a Billing sheet they were editing. 7-day retention, lazy-pruned on insert. Distinct from provider_sheet_backups (cron, CSV in storage).';

--
-- Name: provider_sheets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_sheets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    month integer NOT NULL,
    year integer NOT NULL,
    locked boolean DEFAULT false,
    locked_columns text[] DEFAULT '{}'::text[],
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    payroll smallint DEFAULT 1 NOT NULL,
    CONSTRAINT provider_sheets_month_check CHECK (((month >= 1) AND (month <= 12))),
    CONSTRAINT provider_sheets_payroll_check CHECK ((payroll = ANY (ARRAY[1, 2])))
);

--
-- Name: providers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.providers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    first_name text NOT NULL,
    last_name text NOT NULL,
    specialty text,
    npi text,
    email text,
    phone text,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    clinic_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    level smallint DEFAULT 1 NOT NULL,
    provider_cut_percent numeric DEFAULT 0.7,
    show_visit_type_column boolean DEFAULT false NOT NULL,
    invoice_rate numeric(6,4),
    CONSTRAINT providers_level_check CHECK ((level = ANY (ARRAY[1, 2])))
);

--
-- Name: COLUMN providers.level; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.providers.level IS 'Provider access level: 1 or 2 (default 1). Set by super admin in User Management.';

--
-- Name: COLUMN providers.provider_cut_percent; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.providers.provider_cut_percent IS 'Provider cut percent 0–1 (default 0.7). Provider Cut = Total Payments × this. Set in Super Admin Settings.';

--
-- Name: COLUMN providers.show_visit_type_column; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.providers.show_visit_type_column IS 'When true, provider sheet shows Visit Type column (In-person / Telehealth). Toggled in User Management.';

--
-- Name: COLUMN providers.invoice_rate; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.providers.invoice_rate IS 'Optional per-provider billing percentage (decimal, e.g. 0.0525 = 5.25%). NULL means inherit the clinic''s invoice_rate. Only used when the clinic has invoice_per_provider = true.';

--
-- Name: server_refresh_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.server_refresh_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp(6) with time zone NOT NULL,
    revoked_at timestamp(6) with time zone,
    created_at timestamp(6) with time zone DEFAULT now() NOT NULL
);

--
-- Name: status_colors; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.status_colors (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    status text NOT NULL,
    color text NOT NULL,
    type text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    text_color text DEFAULT '#000000'::text NOT NULL,
    CONSTRAINT status_colors_type_check CHECK ((type = ANY (ARRAY['appointment'::text, 'claim'::text, 'patient_pay'::text, 'month'::text, 'ar_type'::text])))
);

--
-- Name: timecards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.timecards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    clinic_id uuid,
    clock_in timestamp(6) with time zone NOT NULL,
    clock_out timestamp(6) with time zone,
    hours numeric(10,2),
    amount_paid numeric(10,2),
    payment_date date,
    week_start_date date NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    hourly_pay numeric(10,2),
    is_locked boolean DEFAULT false NOT NULL,
    notes text
);

--
-- Name: COLUMN timecards.is_locked; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.timecards.is_locked IS 'When true, super admin has locked this row; edit/delete are disabled in UI until unlocked.';

--
-- Name: todo_lists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.todo_lists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    clinic_id uuid NOT NULL,
    display_id text,
    issue text,
    status text DEFAULT 'Open'::text NOT NULL,
    notes text,
    followup_notes text,
    created_by uuid NOT NULL,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    completed_at timestamp(6) with time zone
);

--
-- Name: COLUMN todo_lists.display_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.todo_lists.display_id IS 'User-entered identifier shown in the Billing To-Do "ID" column (free-form text). Distinct from the row UUID `id`; used as a human reference (claim number, ticket ref, etc.).';

--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    full_name text,
    role text NOT NULL,
    clinic_ids uuid[] DEFAULT '{}'::uuid[],
    highlight_color text,
    created_at timestamp(6) with time zone DEFAULT now(),
    updated_at timestamp(6) with time zone DEFAULT now(),
    hourly_pay numeric(10,2),
    active boolean DEFAULT true NOT NULL,
    password character varying(255),
    CONSTRAINT users_role_check CHECK ((role = ANY (ARRAY['super_admin'::text, 'admin'::text, 'view_only_admin'::text, 'billing_staff'::text, 'view_only_billing'::text, 'provider'::text, 'office_staff'::text, 'official_staff'::text])))
);

--
-- Name: accounts_receivables accounts_receivables_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts_receivables
    ADD CONSTRAINT accounts_receivables_pkey PRIMARY KEY (id);

--
-- Name: ar_backups ar_backups_clinic_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ar_backups
    ADD CONSTRAINT ar_backups_clinic_id_version_key UNIQUE (clinic_id, version);

--
-- Name: ar_backups ar_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ar_backups
    ADD CONSTRAINT ar_backups_pkey PRIMARY KEY (id);

--
-- Name: audit_logs audit_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_pkey PRIMARY KEY (id);

--
-- Name: billing_codes billing_codes_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_codes
    ADD CONSTRAINT billing_codes_code_key UNIQUE (code);

--
-- Name: billing_codes billing_codes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_codes
    ADD CONSTRAINT billing_codes_pkey PRIMARY KEY (id);

--
-- Name: billing_todo_notes billing_todo_notes_clinic_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_todo_notes
    ADD CONSTRAINT billing_todo_notes_clinic_id_key UNIQUE (clinic_id);

--
-- Name: billing_todo_notes billing_todo_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_todo_notes
    ADD CONSTRAINT billing_todo_notes_pkey PRIMARY KEY (id);

--
-- Name: cell_comments cell_comments_clinic_id_sheet_type_row_id_column_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_comments
    ADD CONSTRAINT cell_comments_clinic_id_sheet_type_row_id_column_key_key UNIQUE (clinic_id, sheet_type, row_id, column_key);

--
-- Name: cell_comments cell_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_comments
    ADD CONSTRAINT cell_comments_pkey PRIMARY KEY (id);

--
-- Name: cell_highlights cell_highlights_clinic_id_sheet_type_row_id_column_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_highlights
    ADD CONSTRAINT cell_highlights_clinic_id_sheet_type_row_id_column_key_key UNIQUE (clinic_id, sheet_type, row_id, column_key);

--
-- Name: cell_highlights cell_highlights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_highlights
    ADD CONSTRAINT cell_highlights_pkey PRIMARY KEY (id);

--
-- Name: clinic_addresses clinic_addresses_clinic_id_line_index_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinic_addresses
    ADD CONSTRAINT clinic_addresses_clinic_id_line_index_key UNIQUE (clinic_id, line_index);

--
-- Name: clinic_addresses clinic_addresses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinic_addresses
    ADD CONSTRAINT clinic_addresses_pkey PRIMARY KEY (id);

--
-- Name: clinic_invoice_notes clinic_invoice_notes_clinic_id_month_year_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinic_invoice_notes
    ADD CONSTRAINT clinic_invoice_notes_clinic_id_month_year_key UNIQUE (clinic_id, month, year);

--
-- Name: clinic_invoice_notes clinic_invoice_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinic_invoice_notes
    ADD CONSTRAINT clinic_invoice_notes_pkey PRIMARY KEY (id);

--
-- Name: clinics clinics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinics
    ADD CONSTRAINT clinics_pkey PRIMARY KEY (id);

--
-- Name: column_locks column_locks_clinic_id_provider_id_column_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.column_locks
    ADD CONSTRAINT column_locks_clinic_id_provider_id_column_name_key UNIQUE (clinic_id, provider_id, column_name);

--
-- Name: column_locks column_locks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.column_locks
    ADD CONSTRAINT column_locks_pkey PRIMARY KEY (id);

--
-- Name: invite_tokens invite_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invite_tokens
    ADD CONSTRAINT invite_tokens_pkey PRIMARY KEY (token);

--
-- Name: invoice_additional_fee_lines invoice_additional_fee_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_additional_fee_lines
    ADD CONSTRAINT invoice_additional_fee_lines_pkey PRIMARY KEY (id);

--
-- Name: invoice_provider_lines invoice_provider_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_provider_lines
    ADD CONSTRAINT invoice_provider_lines_pkey PRIMARY KEY (id);

--
-- Name: invoice_provider_lines invoice_provider_lines_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_provider_lines
    ADD CONSTRAINT invoice_provider_lines_unique UNIQUE (invoice_id, provider_id);

--
-- Name: invoices invoices_clinic_month_year_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_clinic_month_year_key UNIQUE (clinic_id, month, year);

--
-- Name: invoices invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);

--
-- Name: is_lock_accounts_receivable is_lock_accounts_receivable_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_accounts_receivable
    ADD CONSTRAINT is_lock_accounts_receivable_pkey PRIMARY KEY (id);

--
-- Name: is_lock_billing_todo is_lock_billing_todo_clinic_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_billing_todo
    ADD CONSTRAINT is_lock_billing_todo_clinic_id_key UNIQUE (clinic_id);

--
-- Name: is_lock_billing_todo is_lock_billing_todo_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_billing_todo
    ADD CONSTRAINT is_lock_billing_todo_pkey PRIMARY KEY (id);

--
-- Name: is_lock_patients is_lock_patients_clinic_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_patients
    ADD CONSTRAINT is_lock_patients_clinic_id_key UNIQUE (clinic_id);

--
-- Name: is_lock_patients is_lock_patients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_patients
    ADD CONSTRAINT is_lock_patients_pkey PRIMARY KEY (id);

--
-- Name: is_lock_providers is_lock_providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_providers
    ADD CONSTRAINT is_lock_providers_pkey PRIMARY KEY (id);

--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

--
-- Name: patients_backups patients_backups_clinic_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients_backups
    ADD CONSTRAINT patients_backups_clinic_id_version_key UNIQUE (clinic_id, version);

--
-- Name: patients_backups patients_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients_backups
    ADD CONSTRAINT patients_backups_pkey PRIMARY KEY (id);

--
-- Name: patients patients_clinic_id_patient_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_clinic_id_patient_id_key UNIQUE (clinic_id, patient_id);

--
-- Name: patients patients_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_pkey PRIMARY KEY (id);

--
-- Name: private_patient_claims private_patient_claims_clinic_id_patient_id_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.private_patient_claims
    ADD CONSTRAINT private_patient_claims_clinic_id_patient_id_key_key UNIQUE (clinic_id, patient_id_key);

--
-- Name: private_patient_claims private_patient_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.private_patient_claims
    ADD CONSTRAINT private_patient_claims_pkey PRIMARY KEY (id);

--
-- Name: provider_logins provider_logins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_logins
    ADD CONSTRAINT provider_logins_pkey PRIMARY KEY (id);

--
-- Name: provider_pay_backups provider_pay_backups_clinic_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay_backups
    ADD CONSTRAINT provider_pay_backups_clinic_id_version_key UNIQUE (clinic_id, version);

--
-- Name: provider_pay_backups provider_pay_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay_backups
    ADD CONSTRAINT provider_pay_backups_pkey PRIMARY KEY (id);

--
-- Name: provider_pay provider_pay_clinic_provider_year_month_payroll_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay
    ADD CONSTRAINT provider_pay_clinic_provider_year_month_payroll_key UNIQUE (clinic_id, provider_id, year, month, payroll);

--
-- Name: provider_pay provider_pay_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay
    ADD CONSTRAINT provider_pay_pkey PRIMARY KEY (id);

--
-- Name: provider_pay_rows provider_pay_rows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay_rows
    ADD CONSTRAINT provider_pay_rows_pkey PRIMARY KEY (id);

--
-- Name: provider_pay_rows provider_pay_rows_provider_pay_id_row_index_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay_rows
    ADD CONSTRAINT provider_pay_rows_provider_pay_id_row_index_key UNIQUE (provider_pay_id, row_index);

--
-- Name: provider_schedules provider_schedules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_schedules
    ADD CONSTRAINT provider_schedules_pkey PRIMARY KEY (id);

--
-- Name: provider_sheet_backups provider_sheet_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_backups
    ADD CONSTRAINT provider_sheet_backups_pkey PRIMARY KEY (id);

--
-- Name: provider_sheet_backups provider_sheet_backups_sheet_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_backups
    ADD CONSTRAINT provider_sheet_backups_sheet_id_version_key UNIQUE (sheet_id, version);

--
-- Name: provider_sheet_rows provider_sheet_rows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_rows
    ADD CONSTRAINT provider_sheet_rows_pkey PRIMARY KEY (id);

--
-- Name: provider_sheet_save_audit provider_sheet_save_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_save_audit
    ADD CONSTRAINT provider_sheet_save_audit_pkey PRIMARY KEY (id);

--
-- Name: provider_sheet_tab_leave_backups provider_sheet_tab_leave_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_tab_leave_backups
    ADD CONSTRAINT provider_sheet_tab_leave_backups_pkey PRIMARY KEY (id);

--
-- Name: provider_sheets provider_sheets_clinic_provider_month_year_payroll_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheets
    ADD CONSTRAINT provider_sheets_clinic_provider_month_year_payroll_key UNIQUE (clinic_id, provider_id, month, year, payroll);

--
-- Name: provider_sheets provider_sheets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheets
    ADD CONSTRAINT provider_sheets_pkey PRIMARY KEY (id);

--
-- Name: providers providers_invoice_rate_range; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.providers
    ADD CONSTRAINT providers_invoice_rate_range CHECK (((invoice_rate IS NULL) OR ((invoice_rate >= (0)::numeric) AND (invoice_rate <= (1)::numeric)))) NOT VALID;

--
-- Name: providers providers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.providers
    ADD CONSTRAINT providers_pkey PRIMARY KEY (id);

--
-- Name: server_refresh_tokens server_refresh_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_refresh_tokens
    ADD CONSTRAINT server_refresh_tokens_pkey PRIMARY KEY (id);

--
-- Name: server_refresh_tokens server_refresh_tokens_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_refresh_tokens
    ADD CONSTRAINT server_refresh_tokens_token_hash_key UNIQUE (token_hash);

--
-- Name: status_colors status_colors_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_colors
    ADD CONSTRAINT status_colors_pkey PRIMARY KEY (id);

--
-- Name: status_colors status_colors_status_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.status_colors
    ADD CONSTRAINT status_colors_status_type_key UNIQUE (status, type);

--
-- Name: timecards timecards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.timecards
    ADD CONSTRAINT timecards_pkey PRIMARY KEY (id);

--
-- Name: todo_lists todo_lists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.todo_lists
    ADD CONSTRAINT todo_lists_pkey PRIMARY KEY (id);

--
-- Name: users users_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

--
-- Name: idx_accounts_receivables_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_accounts_receivables_clinic_id ON public.accounts_receivables USING btree (clinic_id);

--
-- Name: idx_accounts_receivables_clinic_provider_month; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_accounts_receivables_clinic_provider_month ON public.accounts_receivables USING btree (clinic_id, provider_id, ar_year, ar_month);

--
-- Name: idx_accounts_receivables_date_recorded; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_accounts_receivables_date_recorded ON public.accounts_receivables USING btree (date_recorded);

--
-- Name: idx_accounts_receivables_payroll; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_accounts_receivables_payroll ON public.accounts_receivables USING btree (clinic_id, payroll);

--
-- Name: idx_ar_backups_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ar_backups_clinic_id ON public.ar_backups USING btree (clinic_id);

--
-- Name: idx_ar_backups_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ar_backups_created_at ON public.ar_backups USING btree (created_at DESC);

--
-- Name: idx_audit_logs_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_clinic_id ON public.audit_logs USING btree (clinic_id);

--
-- Name: idx_audit_logs_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_created_at ON public.audit_logs USING btree (created_at);

--
-- Name: idx_audit_logs_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_audit_logs_user_id ON public.audit_logs USING btree (user_id);

--
-- Name: idx_billing_todo_notes_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_billing_todo_notes_clinic ON public.billing_todo_notes USING btree (clinic_id);

--
-- Name: idx_cell_comments_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cell_comments_lookup ON public.cell_comments USING btree (clinic_id, sheet_type);

--
-- Name: idx_cell_highlights_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cell_highlights_lookup ON public.cell_highlights USING btree (clinic_id, sheet_type);

--
-- Name: idx_cell_highlights_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cell_highlights_user_id ON public.cell_highlights USING btree (user_id);

--
-- Name: idx_clinic_addresses_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_clinic_addresses_clinic_id ON public.clinic_addresses USING btree (clinic_id);

--
-- Name: idx_clinic_invoice_notes_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_clinic_invoice_notes_lookup ON public.clinic_invoice_notes USING btree (clinic_id, year, month);

--
-- Name: idx_column_locks_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_column_locks_clinic ON public.column_locks USING btree (clinic_id);

--
-- Name: idx_column_locks_column_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_column_locks_column_name ON public.column_locks USING btree (column_name);

--
-- Name: idx_column_locks_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_column_locks_provider ON public.column_locks USING btree (provider_id);

--
-- Name: idx_invoice_additional_fee_lines_clinic_month; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_additional_fee_lines_clinic_month ON public.invoice_additional_fee_lines USING btree (clinic_id, year, month, sort_order);

--
-- Name: idx_invoice_provider_lines_invoice; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_provider_lines_invoice ON public.invoice_provider_lines USING btree (invoice_id);

--
-- Name: idx_invoice_provider_lines_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoice_provider_lines_provider ON public.invoice_provider_lines USING btree (provider_id);

--
-- Name: idx_invoices_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoices_clinic_id ON public.invoices USING btree (clinic_id);

--
-- Name: idx_invoices_year_month; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_invoices_year_month ON public.invoices USING btree (year, month);

--
-- Name: idx_is_lock_accounts_receivable_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_is_lock_accounts_receivable_clinic ON public.is_lock_accounts_receivable USING btree (clinic_id);

--
-- Name: idx_is_lock_billing_todo_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_is_lock_billing_todo_clinic ON public.is_lock_billing_todo USING btree (clinic_id);

--
-- Name: idx_is_lock_patients_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_is_lock_patients_clinic ON public.is_lock_patients USING btree (clinic_id);

--
-- Name: idx_is_lock_providers_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_is_lock_providers_clinic ON public.is_lock_providers USING btree (clinic_id);

--
-- Name: idx_notifications_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_created ON public.notifications USING btree (created_at DESC);

--
-- Name: idx_notifications_read; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_read ON public.notifications USING btree (is_read);

--
-- Name: idx_notifications_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_notifications_user ON public.notifications USING btree (user_id);

--
-- Name: idx_patients_backups_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patients_backups_clinic_id ON public.patients_backups USING btree (clinic_id);

--
-- Name: idx_patients_backups_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patients_backups_created_at ON public.patients_backups USING btree (created_at DESC);

--
-- Name: idx_patients_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patients_clinic_id ON public.patients USING btree (clinic_id);

--
-- Name: idx_patients_patient_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_patients_patient_id ON public.patients USING btree (clinic_id, patient_id);

--
-- Name: idx_private_patient_claims_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_private_patient_claims_clinic_id ON public.private_patient_claims USING btree (clinic_id);

--
-- Name: idx_private_patient_claims_provider_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_private_patient_claims_provider_id ON public.private_patient_claims USING btree (provider_id);

--
-- Name: idx_provider_logins_logged_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_logins_logged_at ON public.provider_logins USING btree (logged_at);

--
-- Name: idx_provider_logins_provider_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_logins_provider_id ON public.provider_logins USING btree (provider_id);

--
-- Name: idx_provider_pay_backups_clinic_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_pay_backups_clinic_id ON public.provider_pay_backups USING btree (clinic_id);

--
-- Name: idx_provider_pay_backups_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_pay_backups_created_at ON public.provider_pay_backups USING btree (created_at DESC);

--
-- Name: idx_provider_pay_clinic_provider_year_month; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_pay_clinic_provider_year_month ON public.provider_pay USING btree (clinic_id, provider_id, year, month);

--
-- Name: idx_provider_pay_payroll; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_pay_payroll ON public.provider_pay USING btree (clinic_id, provider_id, year, month, payroll);

--
-- Name: idx_provider_pay_rows_provider_pay_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_pay_rows_provider_pay_id ON public.provider_pay_rows USING btree (provider_pay_id);

--
-- Name: idx_provider_schedules_clinic_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_schedules_clinic_provider ON public.provider_schedules USING btree (clinic_id, provider_id);

--
-- Name: idx_provider_schedules_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_schedules_date ON public.provider_schedules USING btree (date_of_service);

--
-- Name: idx_provider_schedules_provider_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_schedules_provider_id ON public.provider_schedules USING btree (provider_id);

--
-- Name: idx_provider_sheet_backups_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_backups_created_at ON public.provider_sheet_backups USING btree (created_at DESC);

--
-- Name: idx_provider_sheet_backups_sheet_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_backups_sheet_id ON public.provider_sheet_backups USING btree (sheet_id);

--
-- Name: idx_provider_sheet_rows_sheet_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_rows_sheet_id ON public.provider_sheet_rows USING btree (sheet_id);

--
-- Name: idx_provider_sheet_rows_sheet_sort; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_rows_sheet_sort ON public.provider_sheet_rows USING btree (sheet_id, sort_order);

--
-- Name: idx_provider_sheet_save_audit_correlation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_save_audit_correlation ON public.provider_sheet_save_audit USING btree (correlation_id) WHERE (correlation_id IS NOT NULL);

--
-- Name: idx_provider_sheet_save_audit_kind_clinic_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_save_audit_kind_clinic_time ON public.provider_sheet_save_audit USING btree (sheet_kind, clinic_id, created_at DESC);

--
-- Name: idx_provider_sheet_save_audit_scope_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_save_audit_scope_time ON public.provider_sheet_save_audit USING btree (clinic_id, provider_id, selected_month_key, created_at DESC);

--
-- Name: idx_provider_sheet_save_audit_sheet_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_save_audit_sheet_time ON public.provider_sheet_save_audit USING btree (sheet_id, created_at DESC) WHERE (sheet_id IS NOT NULL);

--
-- Name: idx_provider_sheet_tab_leave_backups_sheet_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheet_tab_leave_backups_sheet_created ON public.provider_sheet_tab_leave_backups USING btree (sheet_id, created_at DESC);

--
-- Name: idx_provider_sheets_clinic_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheets_clinic_provider ON public.provider_sheets USING btree (clinic_id, provider_id);

--
-- Name: idx_provider_sheets_month_year; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheets_month_year ON public.provider_sheets USING btree (year, month);

--
-- Name: idx_provider_sheets_payroll; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_provider_sheets_payroll ON public.provider_sheets USING btree (clinic_id, provider_id, year, month, payroll);

--
-- Name: idx_providers_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_providers_active ON public.providers USING btree (active);

--
-- Name: idx_providers_clinic_ids; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_providers_clinic_ids ON public.providers USING gin (clinic_ids);

--
-- Name: idx_server_refresh_tokens_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_server_refresh_tokens_expires_at ON public.server_refresh_tokens USING btree (expires_at) WHERE (revoked_at IS NULL);

--
-- Name: idx_server_refresh_tokens_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_server_refresh_tokens_user_id ON public.server_refresh_tokens USING btree (user_id);

--
-- Name: idx_status_colors_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_status_colors_type ON public.status_colors USING btree (type);

--
-- Name: idx_timecards_user_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_timecards_user_id ON public.timecards USING btree (user_id);

--
-- Name: idx_timecards_week_start; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_timecards_week_start ON public.timecards USING btree (week_start_date);

--
-- Name: idx_todo_lists_clinic; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_todo_lists_clinic ON public.todo_lists USING btree (clinic_id);

--
-- Name: idx_todo_lists_created_by; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_todo_lists_created_by ON public.todo_lists USING btree (created_by);

--
-- Name: idx_todo_lists_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_todo_lists_status ON public.todo_lists USING btree (status);

--
-- Name: idx_users_clinic_ids; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_users_clinic_ids ON public.users USING gin (clinic_ids);

--
-- Name: is_lock_accounts_receivable_clinic_id_month_key_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX is_lock_accounts_receivable_clinic_id_month_key_key ON public.is_lock_accounts_receivable USING btree (clinic_id, month_key);

--
-- Name: is_lock_providers_clinic_month_provider_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX is_lock_providers_clinic_month_provider_key ON public.is_lock_providers USING btree (clinic_id, month_key, provider_id);

--
-- Name: users on_user_provider_ensure_level; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER on_user_provider_ensure_level AFTER INSERT ON public.users FOR EACH ROW EXECUTE FUNCTION public.ensure_provider_for_provider_user();

--
-- Name: provider_schedules provider_schedules_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER provider_schedules_updated_at BEFORE UPDATE ON public.provider_schedules FOR EACH ROW EXECUTE FUNCTION public.update_provider_schedules_updated_at();

--
-- Name: cell_comments trigger_cell_comments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_cell_comments_updated_at BEFORE UPDATE ON public.cell_comments FOR EACH ROW EXECUTE FUNCTION public.update_cell_comments_updated_at();

--
-- Name: column_locks trigger_column_locks_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_column_locks_updated_at BEFORE UPDATE ON public.column_locks FOR EACH ROW EXECUTE FUNCTION public.update_column_locks_updated_at();

--
-- Name: is_lock_accounts_receivable trigger_is_lock_accounts_receivable_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_is_lock_accounts_receivable_updated_at BEFORE UPDATE ON public.is_lock_accounts_receivable FOR EACH ROW EXECUTE FUNCTION public.update_is_lock_accounts_receivable_updated_at();

--
-- Name: is_lock_billing_todo trigger_is_lock_billing_todo_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_is_lock_billing_todo_updated_at BEFORE UPDATE ON public.is_lock_billing_todo FOR EACH ROW EXECUTE FUNCTION public.update_is_lock_billing_todo_updated_at();

--
-- Name: is_lock_patients trigger_is_lock_patients_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_is_lock_patients_updated_at BEFORE UPDATE ON public.is_lock_patients FOR EACH ROW EXECUTE FUNCTION public.update_is_lock_patients_updated_at();

--
-- Name: is_lock_providers trigger_is_lock_providers_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_is_lock_providers_updated_at BEFORE UPDATE ON public.is_lock_providers FOR EACH ROW EXECUTE FUNCTION public.update_is_lock_providers_updated_at();

--
-- Name: private_patient_claims trigger_private_patient_claims_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trigger_private_patient_claims_updated_at BEFORE UPDATE ON public.private_patient_claims FOR EACH ROW EXECUTE FUNCTION public.update_private_patient_claims_updated_at();

--
-- Name: billing_codes update_billing_codes_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_billing_codes_updated_at BEFORE UPDATE ON public.billing_codes FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: billing_todo_notes update_billing_todo_notes_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_billing_todo_notes_updated_at BEFORE UPDATE ON public.billing_todo_notes FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: clinics update_clinics_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_clinics_updated_at BEFORE UPDATE ON public.clinics FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: patients update_patients_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_patients_updated_at BEFORE UPDATE ON public.patients FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: provider_sheet_rows update_provider_sheet_rows_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_provider_sheet_rows_updated_at BEFORE UPDATE ON public.provider_sheet_rows FOR EACH ROW EXECUTE FUNCTION public.update_provider_sheet_rows_updated_at();

--
-- Name: provider_sheets update_provider_sheets_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_provider_sheets_updated_at BEFORE UPDATE ON public.provider_sheets FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: providers update_providers_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_providers_updated_at BEFORE UPDATE ON public.providers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: timecards update_timecards_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_timecards_updated_at BEFORE UPDATE ON public.timecards FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: todo_lists update_todo_lists_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_todo_lists_updated_at BEFORE UPDATE ON public.todo_lists FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: users update_users_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

--
-- Name: accounts_receivables accounts_receivables_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts_receivables
    ADD CONSTRAINT accounts_receivables_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: accounts_receivables accounts_receivables_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounts_receivables
    ADD CONSTRAINT accounts_receivables_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE SET NULL;

--
-- Name: ar_backups ar_backups_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ar_backups
    ADD CONSTRAINT ar_backups_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: audit_logs audit_logs_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE SET NULL;

--
-- Name: audit_logs audit_logs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: billing_todo_notes billing_todo_notes_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.billing_todo_notes
    ADD CONSTRAINT billing_todo_notes_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: cell_comments cell_comments_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_comments
    ADD CONSTRAINT cell_comments_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: cell_highlights cell_highlights_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_highlights
    ADD CONSTRAINT cell_highlights_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: cell_highlights cell_highlights_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cell_highlights
    ADD CONSTRAINT cell_highlights_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: clinic_addresses clinic_addresses_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinic_addresses
    ADD CONSTRAINT clinic_addresses_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: clinic_invoice_notes clinic_invoice_notes_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.clinic_invoice_notes
    ADD CONSTRAINT clinic_invoice_notes_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: column_locks column_locks_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.column_locks
    ADD CONSTRAINT column_locks_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: column_locks column_locks_locked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.column_locks
    ADD CONSTRAINT column_locks_locked_by_fkey FOREIGN KEY (locked_by) REFERENCES public.users(id);

--
-- Name: column_locks column_locks_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.column_locks
    ADD CONSTRAINT column_locks_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: invoice_additional_fee_lines invoice_additional_fee_lines_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_additional_fee_lines
    ADD CONSTRAINT invoice_additional_fee_lines_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: invoice_provider_lines invoice_provider_lines_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_provider_lines
    ADD CONSTRAINT invoice_provider_lines_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES public.invoices(id) ON DELETE CASCADE;

--
-- Name: invoice_provider_lines invoice_provider_lines_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_provider_lines
    ADD CONSTRAINT invoice_provider_lines_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: invoices invoices_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: is_lock_accounts_receivable is_lock_accounts_receivable_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_accounts_receivable
    ADD CONSTRAINT is_lock_accounts_receivable_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: is_lock_billing_todo is_lock_billing_todo_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_billing_todo
    ADD CONSTRAINT is_lock_billing_todo_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: is_lock_patients is_lock_patients_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_patients
    ADD CONSTRAINT is_lock_patients_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: is_lock_providers is_lock_providers_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_providers
    ADD CONSTRAINT is_lock_providers_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: is_lock_providers is_lock_providers_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.is_lock_providers
    ADD CONSTRAINT is_lock_providers_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: notifications notifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: patients_backups patients_backups_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients_backups
    ADD CONSTRAINT patients_backups_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: patients patients_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: private_patient_claims private_patient_claims_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.private_patient_claims
    ADD CONSTRAINT private_patient_claims_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: private_patient_claims private_patient_claims_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.private_patient_claims
    ADD CONSTRAINT private_patient_claims_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: provider_logins provider_logins_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_logins
    ADD CONSTRAINT provider_logins_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: provider_pay_backups provider_pay_backups_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay_backups
    ADD CONSTRAINT provider_pay_backups_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: provider_pay provider_pay_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay
    ADD CONSTRAINT provider_pay_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: provider_pay provider_pay_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay
    ADD CONSTRAINT provider_pay_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: provider_pay_rows provider_pay_rows_provider_pay_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_pay_rows
    ADD CONSTRAINT provider_pay_rows_provider_pay_id_fkey FOREIGN KEY (provider_pay_id) REFERENCES public.provider_pay(id) ON DELETE CASCADE;

--
-- Name: provider_schedules provider_schedules_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_schedules
    ADD CONSTRAINT provider_schedules_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: provider_schedules provider_schedules_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_schedules
    ADD CONSTRAINT provider_schedules_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: provider_sheet_backups provider_sheet_backups_sheet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_backups
    ADD CONSTRAINT provider_sheet_backups_sheet_id_fkey FOREIGN KEY (sheet_id) REFERENCES public.provider_sheets(id) ON DELETE CASCADE;

--
-- Name: provider_sheet_rows provider_sheet_rows_sheet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_rows
    ADD CONSTRAINT provider_sheet_rows_sheet_id_fkey FOREIGN KEY (sheet_id) REFERENCES public.provider_sheets(id) ON DELETE CASCADE;

--
-- Name: provider_sheet_tab_leave_backups provider_sheet_tab_leave_backups_sheet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_tab_leave_backups
    ADD CONSTRAINT provider_sheet_tab_leave_backups_sheet_id_fkey FOREIGN KEY (sheet_id) REFERENCES public.provider_sheets(id) ON DELETE CASCADE;

--
-- Name: provider_sheet_tab_leave_backups provider_sheet_tab_leave_backups_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheet_tab_leave_backups
    ADD CONSTRAINT provider_sheet_tab_leave_backups_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;

--
-- Name: provider_sheets provider_sheets_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheets
    ADD CONSTRAINT provider_sheets_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: provider_sheets provider_sheets_provider_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_sheets
    ADD CONSTRAINT provider_sheets_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES public.providers(id) ON DELETE CASCADE;

--
-- Name: server_refresh_tokens server_refresh_tokens_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.server_refresh_tokens
    ADD CONSTRAINT server_refresh_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: timecards timecards_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.timecards
    ADD CONSTRAINT timecards_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE SET NULL;

--
-- Name: timecards timecards_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.timecards
    ADD CONSTRAINT timecards_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

--
-- Name: todo_lists todo_lists_clinic_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.todo_lists
    ADD CONSTRAINT todo_lists_clinic_id_fkey FOREIGN KEY (clinic_id) REFERENCES public.clinics(id) ON DELETE CASCADE;

--
-- Name: todo_lists todo_lists_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.todo_lists
    ADD CONSTRAINT todo_lists_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE CASCADE;

--
--

