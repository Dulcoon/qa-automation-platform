CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"project_id" uuid,
	"event_type" varchar(80) NOT NULL,
	"resource_type" varchar(60) NOT NULL,
	"resource_id" uuid,
	"metadata_redacted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" varchar(128) NOT NULL,
	"csrf_token_hash" varchar(128) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"ip_address_redacted" varchar(64),
	"user_agent" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(255) NOT NULL,
	"display_name" varchar(120) NOT NULL,
	"password_hash" text,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"email_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "workspace_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" varchar(20) DEFAULT 'member' NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(120) NOT NULL,
	"slug" varchar(80) NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "project_environments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"environment_type" varchar(20) DEFAULT 'staging' NOT NULL,
	"base_url" text NOT NULL,
	"allowed_hosts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" varchar(160) NOT NULL,
	"description" text,
	"default_environment_id" uuid,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "target_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"role_profile_id" uuid NOT NULL,
	"label" varchar(120) NOT NULL,
	"username_ciphertext" text NOT NULL,
	"password_ciphertext" text NOT NULL,
	"secret_key_version" varchar(20) DEFAULT 'v1' NOT NULL,
	"login_strategy" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" varchar(30) DEFAULT 'pending_verification' NOT NULL,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "target_role_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"role_type" varchar(20) DEFAULT 'authenticated' NOT NULL,
	"description" text,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_fixtures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid,
	"fixture_key" varchar(120) NOT NULL,
	"value_type" varchar(32) DEFAULT 'static_safe' NOT NULL,
	"value_plaintext_or_template" text,
	"value_ciphertext" text,
	"secret_key_version" varchar(20),
	"description" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_model_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_connection_id" uuid NOT NULL,
	"model_identifier" varchar(120) NOT NULL,
	"display_name" varchar(120) NOT NULL,
	"capabilities" jsonb DEFAULT '{"text":true,"vision":false,"structuredOutput":false}'::jsonb NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_provider_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" varchar(32) NOT NULL,
	"name" varchar(120) NOT NULL,
	"api_key_ciphertext" text NOT NULL,
	"masked_key" varchar(32) NOT NULL,
	"secret_key_version" varchar(20) DEFAULT 'v1' NOT NULL,
	"base_url" text,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"last_connection_test_at" timestamp with time zone,
	"last_connection_status" varchar(30),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_task_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"task_type" varchar(32) NOT NULL,
	"model_profile_id" uuid NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovered_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"knowledge_base_version_id" uuid NOT NULL,
	"route_id" uuid NOT NULL,
	"role_profile_id" uuid NOT NULL,
	"title" varchar(255),
	"page_fingerprint" varchar(128) NOT NULL,
	"screenshot_artifact_id" uuid,
	"visited_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovered_routes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"knowledge_base_version_id" uuid NOT NULL,
	"normalized_path" varchar(512) NOT NULL,
	"example_url" text NOT NULL,
	"route_type" varchar(32) DEFAULT 'page' NOT NULL,
	"first_seen_role_id" uuid,
	"visit_status" varchar(32) DEFAULT 'discovered' NOT NULL,
	"source" varchar(32) DEFAULT 'dom' NOT NULL,
	"confidence" real DEFAULT 1 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovered_ui_elements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"discovered_page_id" uuid NOT NULL,
	"element_type" varchar(48) NOT NULL,
	"accessible_name" varchar(255),
	"text_excerpt_redacted" varchar(500),
	"locator_hint" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"visual_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" varchar(32) DEFAULT 'accessibility_tree' NOT NULL,
	"confidence" real DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovery_role_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"discovery_run_id" uuid NOT NULL,
	"role_profile_id" uuid NOT NULL,
	"target_account_id" uuid,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"pages_visited" integer DEFAULT 0 NOT NULL,
	"actions_attempted" integer DEFAULT 0 NOT NULL,
	"actions_blocked" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovery_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"config_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" varchar(64),
	"error_message_safe" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_base_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"discovery_run_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"status" varchar(24) DEFAULT 'ready' NOT NULL,
	"coverage_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "knowledge_base_versions_discovery_run_id_unique" UNIQUE("discovery_run_id")
);
--> statement-breakpoint
CREATE TABLE "observed_api_endpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"knowledge_base_version_id" uuid NOT NULL,
	"method" varchar(16) NOT NULL,
	"normalized_path" varchar(512) NOT NULL,
	"host" varchar(255) NOT NULL,
	"content_type" varchar(120),
	"observed_status_codes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"initiating_route_id" uuid,
	"role_profile_id" uuid,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"occurrence_count" integer DEFAULT 1 NOT NULL,
	"redacted_sample" jsonb
);
--> statement-breakpoint
CREATE TABLE "role_access_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"knowledge_base_version_id" uuid NOT NULL,
	"role_profile_id" uuid NOT NULL,
	"route_id" uuid,
	"ui_element_id" uuid,
	"action_key" varchar(160),
	"access_observation" varchar(32) NOT NULL,
	"evidence_artifact_id" uuid,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_assertions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"test_case_version_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"assertion_type" varchar(40) NOT NULL,
	"target" jsonb NOT NULL,
	"expected" jsonb NOT NULL,
	"required" boolean DEFAULT true NOT NULL,
	"description" text
);
--> statement-breakpoint
CREATE TABLE "test_case_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"knowledge_base_version_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"provider_connection_id" uuid,
	"model_profile_id" uuid,
	"scope" varchar(64) DEFAULT 'all_discovered_features' NOT NULL,
	"categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prioritization" varchar(32) DEFAULT 'risk_based' NOT NULL,
	"status" varchar(24) DEFAULT 'queued' NOT NULL,
	"generated_count" integer DEFAULT 0 NOT NULL,
	"rejected_invalid_count" integer DEFAULT 0 NOT NULL,
	"error_code" varchar(64),
	"error_message_safe" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_case_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"test_case_id" uuid NOT NULL,
	"version_number" integer NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text,
	"category" varchar(48) NOT NULL,
	"priority" varchar(20) DEFAULT 'medium' NOT NULL,
	"role_profile_id" uuid,
	"preconditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expected_summary" text,
	"change_summary" text,
	"status" varchar(24) DEFAULT 'draft' NOT NULL,
	"review_comment" text,
	"created_by" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"case_key" varchar(64) NOT NULL,
	"source" varchar(20) DEFAULT 'manual' NOT NULL,
	"generation_id" uuid,
	"knowledge_base_version_id" uuid,
	"current_approved_version_id" uuid,
	"latest_version_id" uuid,
	"is_deprecated" boolean DEFAULT false NOT NULL,
	"deprecated_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"test_case_version_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"action_type" varchar(32) NOT NULL,
	"target" jsonb,
	"input" jsonb,
	"safety_class" varchar(32) DEFAULT 'read_only' NOT NULL,
	"timeout_ms" integer DEFAULT 10000 NOT NULL,
	"failure_policy" varchar(32) DEFAULT 'abort_test' NOT NULL,
	"description" text
);
--> statement-breakpoint
CREATE TABLE "test_suite_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"test_suite_id" uuid NOT NULL,
	"test_case_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "test_suites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" varchar(160) NOT NULL,
	"description" text,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" varchar(20) DEFAULT 'active' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"execution_run_id" uuid,
	"execution_item_id" uuid,
	"discovery_run_id" uuid,
	"artifact_type" varchar(32) NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" varchar(120) NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"redaction_status" varchar(32) DEFAULT 'redacted' NOT NULL,
	"retention_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assertion_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_item_id" uuid NOT NULL,
	"assertion_id" uuid,
	"assertion_snapshot" jsonb NOT NULL,
	"status" varchar(24) NOT NULL,
	"expected_redacted" jsonb NOT NULL,
	"actual_redacted" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"evidence_artifact_id" uuid,
	"evaluated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "execution_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_run_id" uuid NOT NULL,
	"test_case_id" uuid NOT NULL,
	"test_case_version_id" uuid NOT NULL,
	"role_profile_id" uuid,
	"target_account_id" uuid,
	"retry_of_item_id" uuid,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"outcome" varchar(24),
	"attempt_number" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"duration_ms" integer,
	"failure_code" varchar(64),
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "execution_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"environment_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"run_type" varchar(20) NOT NULL,
	"suite_id" uuid,
	"parent_execution_run_id" uuid,
	"environment_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" varchar(32) DEFAULT 'queued' NOT NULL,
	"outcome_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"browser_name" varchar(32) DEFAULT 'chromium' NOT NULL,
	"browser_version" varchar(64),
	"worker_id" varchar(120),
	"concurrency_snapshot" integer DEFAULT 1 NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "failure_analyses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_item_id" uuid NOT NULL,
	"provider_connection_id" uuid,
	"model_profile_id" uuid,
	"analysis_status" varchar(24) DEFAULT 'pending' NOT NULL,
	"classification" varchar(48),
	"likely_root_cause" text,
	"evidence_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"recommendations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confidence" varchar(16),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "failure_analyses_execution_item_id_unique" UNIQUE("execution_item_id")
);
--> statement-breakpoint
CREATE TABLE "qa_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"execution_run_id" uuid NOT NULL,
	"report_type" varchar(32) NOT NULL,
	"format" varchar(16) DEFAULT 'json' NOT NULL,
	"storage_artifact_id" uuid,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"generated_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "step_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_item_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"status" varchar(24) NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"duration_ms" integer,
	"safe_output" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" varchar(64),
	"error_message_safe" text
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_environments" ADD CONSTRAINT "project_environments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_default_environment_id_project_environments_id_fk" FOREIGN KEY ("default_environment_id") REFERENCES "public"."project_environments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "target_accounts" ADD CONSTRAINT "target_accounts_role_profile_id_target_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "target_role_profiles" ADD CONSTRAINT "target_role_profiles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_fixtures" ADD CONSTRAINT "test_fixtures_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_fixtures" ADD CONSTRAINT "test_fixtures_environment_id_project_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."project_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_fixtures" ADD CONSTRAINT "test_fixtures_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_model_profiles" ADD CONSTRAINT "ai_model_profiles_provider_connection_id_ai_provider_connections_id_fk" FOREIGN KEY ("provider_connection_id") REFERENCES "public"."ai_provider_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_provider_connections" ADD CONSTRAINT "ai_provider_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_task_bindings" ADD CONSTRAINT "ai_task_bindings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_task_bindings" ADD CONSTRAINT "ai_task_bindings_model_profile_id_ai_model_profiles_id_fk" FOREIGN KEY ("model_profile_id") REFERENCES "public"."ai_model_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_pages" ADD CONSTRAINT "discovered_pages_knowledge_base_version_id_knowledge_base_versions_id_fk" FOREIGN KEY ("knowledge_base_version_id") REFERENCES "public"."knowledge_base_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_pages" ADD CONSTRAINT "discovered_pages_route_id_discovered_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."discovered_routes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_pages" ADD CONSTRAINT "discovered_pages_role_profile_id_target_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_routes" ADD CONSTRAINT "discovered_routes_knowledge_base_version_id_knowledge_base_versions_id_fk" FOREIGN KEY ("knowledge_base_version_id") REFERENCES "public"."knowledge_base_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_routes" ADD CONSTRAINT "discovered_routes_first_seen_role_id_target_role_profiles_id_fk" FOREIGN KEY ("first_seen_role_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovered_ui_elements" ADD CONSTRAINT "discovered_ui_elements_discovered_page_id_discovered_pages_id_fk" FOREIGN KEY ("discovered_page_id") REFERENCES "public"."discovered_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_role_runs" ADD CONSTRAINT "discovery_role_runs_discovery_run_id_discovery_runs_id_fk" FOREIGN KEY ("discovery_run_id") REFERENCES "public"."discovery_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_role_runs" ADD CONSTRAINT "discovery_role_runs_role_profile_id_target_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_role_runs" ADD CONSTRAINT "discovery_role_runs_target_account_id_target_accounts_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."target_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_environment_id_project_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."project_environments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discovery_runs" ADD CONSTRAINT "discovery_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_base_versions" ADD CONSTRAINT "knowledge_base_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_base_versions" ADD CONSTRAINT "knowledge_base_versions_discovery_run_id_discovery_runs_id_fk" FOREIGN KEY ("discovery_run_id") REFERENCES "public"."discovery_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_base_versions" ADD CONSTRAINT "knowledge_base_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observed_api_endpoints" ADD CONSTRAINT "observed_api_endpoints_knowledge_base_version_id_knowledge_base_versions_id_fk" FOREIGN KEY ("knowledge_base_version_id") REFERENCES "public"."knowledge_base_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observed_api_endpoints" ADD CONSTRAINT "observed_api_endpoints_initiating_route_id_discovered_routes_id_fk" FOREIGN KEY ("initiating_route_id") REFERENCES "public"."discovered_routes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "observed_api_endpoints" ADD CONSTRAINT "observed_api_endpoints_role_profile_id_target_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_access_observations" ADD CONSTRAINT "role_access_observations_knowledge_base_version_id_knowledge_base_versions_id_fk" FOREIGN KEY ("knowledge_base_version_id") REFERENCES "public"."knowledge_base_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_access_observations" ADD CONSTRAINT "role_access_observations_role_profile_id_target_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_access_observations" ADD CONSTRAINT "role_access_observations_route_id_discovered_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."discovered_routes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_access_observations" ADD CONSTRAINT "role_access_observations_ui_element_id_discovered_ui_elements_id_fk" FOREIGN KEY ("ui_element_id") REFERENCES "public"."discovered_ui_elements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_assertions" ADD CONSTRAINT "test_assertions_test_case_version_id_test_case_versions_id_fk" FOREIGN KEY ("test_case_version_id") REFERENCES "public"."test_case_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_generations" ADD CONSTRAINT "test_case_generations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_generations" ADD CONSTRAINT "test_case_generations_knowledge_base_version_id_knowledge_base_versions_id_fk" FOREIGN KEY ("knowledge_base_version_id") REFERENCES "public"."knowledge_base_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_generations" ADD CONSTRAINT "test_case_generations_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_generations" ADD CONSTRAINT "test_case_generations_provider_connection_id_ai_provider_connections_id_fk" FOREIGN KEY ("provider_connection_id") REFERENCES "public"."ai_provider_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_generations" ADD CONSTRAINT "test_case_generations_model_profile_id_ai_model_profiles_id_fk" FOREIGN KEY ("model_profile_id") REFERENCES "public"."ai_model_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_versions" ADD CONSTRAINT "test_case_versions_test_case_id_test_cases_id_fk" FOREIGN KEY ("test_case_id") REFERENCES "public"."test_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_versions" ADD CONSTRAINT "test_case_versions_role_profile_id_target_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_versions" ADD CONSTRAINT "test_case_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_case_versions" ADD CONSTRAINT "test_case_versions_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_generation_id_test_case_generations_id_fk" FOREIGN KEY ("generation_id") REFERENCES "public"."test_case_generations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_knowledge_base_version_id_knowledge_base_versions_id_fk" FOREIGN KEY ("knowledge_base_version_id") REFERENCES "public"."knowledge_base_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_current_approved_version_id_test_case_versions_id_fk" FOREIGN KEY ("current_approved_version_id") REFERENCES "public"."test_case_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_latest_version_id_test_case_versions_id_fk" FOREIGN KEY ("latest_version_id") REFERENCES "public"."test_case_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_steps" ADD CONSTRAINT "test_steps_test_case_version_id_test_case_versions_id_fk" FOREIGN KEY ("test_case_version_id") REFERENCES "public"."test_case_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_suite_items" ADD CONSTRAINT "test_suite_items_test_suite_id_test_suites_id_fk" FOREIGN KEY ("test_suite_id") REFERENCES "public"."test_suites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_suite_items" ADD CONSTRAINT "test_suite_items_test_case_id_test_cases_id_fk" FOREIGN KEY ("test_case_id") REFERENCES "public"."test_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_suites" ADD CONSTRAINT "test_suites_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "test_suites" ADD CONSTRAINT "test_suites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_execution_run_id_execution_runs_id_fk" FOREIGN KEY ("execution_run_id") REFERENCES "public"."execution_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_execution_item_id_execution_items_id_fk" FOREIGN KEY ("execution_item_id") REFERENCES "public"."execution_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_discovery_run_id_discovery_runs_id_fk" FOREIGN KEY ("discovery_run_id") REFERENCES "public"."discovery_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assertion_results" ADD CONSTRAINT "assertion_results_execution_item_id_execution_items_id_fk" FOREIGN KEY ("execution_item_id") REFERENCES "public"."execution_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assertion_results" ADD CONSTRAINT "assertion_results_assertion_id_test_assertions_id_fk" FOREIGN KEY ("assertion_id") REFERENCES "public"."test_assertions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assertion_results" ADD CONSTRAINT "assertion_results_evidence_artifact_id_artifacts_id_fk" FOREIGN KEY ("evidence_artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_items" ADD CONSTRAINT "execution_items_execution_run_id_execution_runs_id_fk" FOREIGN KEY ("execution_run_id") REFERENCES "public"."execution_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_items" ADD CONSTRAINT "execution_items_test_case_id_test_cases_id_fk" FOREIGN KEY ("test_case_id") REFERENCES "public"."test_cases"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_items" ADD CONSTRAINT "execution_items_test_case_version_id_test_case_versions_id_fk" FOREIGN KEY ("test_case_version_id") REFERENCES "public"."test_case_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_items" ADD CONSTRAINT "execution_items_role_profile_id_target_role_profiles_id_fk" FOREIGN KEY ("role_profile_id") REFERENCES "public"."target_role_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_items" ADD CONSTRAINT "execution_items_target_account_id_target_accounts_id_fk" FOREIGN KEY ("target_account_id") REFERENCES "public"."target_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_items" ADD CONSTRAINT "execution_items_retry_of_item_id_execution_items_id_fk" FOREIGN KEY ("retry_of_item_id") REFERENCES "public"."execution_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_runs" ADD CONSTRAINT "execution_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_runs" ADD CONSTRAINT "execution_runs_environment_id_project_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."project_environments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_runs" ADD CONSTRAINT "execution_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_runs" ADD CONSTRAINT "execution_runs_suite_id_test_suites_id_fk" FOREIGN KEY ("suite_id") REFERENCES "public"."test_suites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "execution_runs" ADD CONSTRAINT "execution_runs_parent_execution_run_id_execution_runs_id_fk" FOREIGN KEY ("parent_execution_run_id") REFERENCES "public"."execution_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "failure_analyses" ADD CONSTRAINT "failure_analyses_execution_item_id_execution_items_id_fk" FOREIGN KEY ("execution_item_id") REFERENCES "public"."execution_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "failure_analyses" ADD CONSTRAINT "failure_analyses_provider_connection_id_ai_provider_connections_id_fk" FOREIGN KEY ("provider_connection_id") REFERENCES "public"."ai_provider_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "failure_analyses" ADD CONSTRAINT "failure_analyses_model_profile_id_ai_model_profiles_id_fk" FOREIGN KEY ("model_profile_id") REFERENCES "public"."ai_model_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_reports" ADD CONSTRAINT "qa_reports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_reports" ADD CONSTRAINT "qa_reports_execution_run_id_execution_runs_id_fk" FOREIGN KEY ("execution_run_id") REFERENCES "public"."execution_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_reports" ADD CONSTRAINT "qa_reports_storage_artifact_id_artifacts_id_fk" FOREIGN KEY ("storage_artifact_id") REFERENCES "public"."artifacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qa_reports" ADD CONSTRAINT "qa_reports_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "step_results" ADD CONSTRAINT "step_results_execution_item_id_execution_items_id_fk" FOREIGN KEY ("execution_item_id") REFERENCES "public"."execution_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_ws_created_idx" ON "audit_events" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "user_sessions_user_id_idx" ON "user_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_members_ws_user_uq" ON "workspace_members" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_environments_proj_name_uq" ON "project_environments" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "project_environments_proj_default_idx" ON "project_environments" USING btree ("project_id","is_default");--> statement-breakpoint
CREATE INDEX "projects_ws_status_idx" ON "projects" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "target_role_profiles_proj_name_uq" ON "target_role_profiles" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "target_role_profiles_proj_enabled_idx" ON "target_role_profiles" USING btree ("project_id","is_enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "test_fixtures_proj_env_key_uq" ON "test_fixtures" USING btree ("project_id","environment_id","fixture_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_model_profiles_conn_model_uq" ON "ai_model_profiles" USING btree ("provider_connection_id","model_identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_provider_connections_ws_name_uq" ON "ai_provider_connections" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_task_bindings_ws_task_uq" ON "ai_task_bindings" USING btree ("workspace_id","task_type");--> statement-breakpoint
CREATE INDEX "discovered_routes_kb_path_idx" ON "discovered_routes" USING btree ("knowledge_base_version_id","normalized_path");--> statement-breakpoint
CREATE INDEX "discovery_role_runs_run_role_idx" ON "discovery_role_runs" USING btree ("discovery_run_id","role_profile_id");--> statement-breakpoint
CREATE INDEX "discovery_runs_proj_created_idx" ON "discovery_runs" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "kb_versions_proj_ver_uq" ON "knowledge_base_versions" USING btree ("project_id","version_number");--> statement-breakpoint
CREATE INDEX "observed_api_kb_method_path_idx" ON "observed_api_endpoints" USING btree ("knowledge_base_version_id","method","normalized_path");--> statement-breakpoint
CREATE UNIQUE INDEX "test_assertions_ver_seq_uq" ON "test_assertions" USING btree ("test_case_version_id","sequence");--> statement-breakpoint
CREATE INDEX "test_case_generations_proj_created_idx" ON "test_case_generations" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "test_case_versions_case_ver_uq" ON "test_case_versions" USING btree ("test_case_id","version_number");--> statement-breakpoint
CREATE INDEX "test_case_versions_case_status_idx" ON "test_case_versions" USING btree ("test_case_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "test_cases_proj_key_uq" ON "test_cases" USING btree ("project_id","case_key");--> statement-breakpoint
CREATE INDEX "test_cases_proj_deprecated_idx" ON "test_cases" USING btree ("project_id","is_deprecated");--> statement-breakpoint
CREATE UNIQUE INDEX "test_steps_ver_seq_uq" ON "test_steps" USING btree ("test_case_version_id","sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "test_suite_items_suite_case_uq" ON "test_suite_items" USING btree ("test_suite_id","test_case_id");--> statement-breakpoint
CREATE INDEX "test_suite_items_suite_seq_idx" ON "test_suite_items" USING btree ("test_suite_id","sequence");--> statement-breakpoint
CREATE INDEX "artifacts_item_type_idx" ON "artifacts" USING btree ("execution_item_id","artifact_type");--> statement-breakpoint
CREATE INDEX "execution_items_run_outcome_idx" ON "execution_items" USING btree ("execution_run_id","outcome");--> statement-breakpoint
CREATE INDEX "execution_runs_proj_created_idx" ON "execution_runs" USING btree ("project_id","created_at");