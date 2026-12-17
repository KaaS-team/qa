{{- define "kaas-qa.name" -}}
{{- .Release.Name | trunc 50 | trimSuffix "-" -}}
{{- end -}}

{{- define "kaas-qa.labels" -}}
app.kubernetes.io/name: kaas-qa
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "kaas-qa.image" -}}
{{ .Values.image.repository }}:{{ .Values.image.tag }}
{{- end -}}

{{- define "kaas-qa.runnerImage" -}}
{{- if .Values.runner.image.repository -}}
{{ .Values.runner.image.repository }}:{{ default .Values.image.tag .Values.runner.image.tag }}
{{- else -}}
{{ include "kaas-qa.image" . }}
{{- end -}}
{{- end -}}

{{- define "kaas-qa.secretEnv" -}}
- name: {{ .name }}
  valueFrom:
    secretKeyRef:
      name: {{ .secret | quote }}
      key: {{ .key | quote }}
{{- end -}}

{{/* Host of a Langfuse store: the bundled Service, or the configured external host. */}}
{{- define "kaas-qa.lfhost" -}}
{{- if .store.enabled -}}{{ include "kaas-qa.name" .root }}-lf-{{ .name }}{{- else -}}{{ .store.host }}{{- end -}}
{{- end -}}

{{/* Env shared by Langfuse web and worker. Passwords come from the existing Secret. */}}
{{- define "kaas-qa.lfenv" -}}
{{- $s := .Values.langfuse.existingSecret }}
{{- include "kaas-qa.secretEnv" (dict "name" "POSTGRES_PASSWORD" "secret" $s "key" "postgres-password") }}
{{ include "kaas-qa.secretEnv" (dict "name" "CLICKHOUSE_PASSWORD" "secret" $s "key" "clickhouse-password") }}
{{ include "kaas-qa.secretEnv" (dict "name" "REDIS_AUTH" "secret" $s "key" "redis-password") }}
{{ include "kaas-qa.secretEnv" (dict "name" "LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY" "secret" $s "key" "minio-password") }}
{{ include "kaas-qa.secretEnv" (dict "name" "SALT" "secret" $s "key" "salt") }}
{{ include "kaas-qa.secretEnv" (dict "name" "ENCRYPTION_KEY" "secret" $s "key" "encryption-key") }}
{{ include "kaas-qa.secretEnv" (dict "name" "NEXTAUTH_SECRET" "secret" $s "key" "nextauth-secret") }}
- name: DATABASE_URL
  value: {{ printf "postgresql://langfuse:$(POSTGRES_PASSWORD)@%s:5432/langfuse" (include "kaas-qa.lfhost" (dict "root" . "name" "postgres" "store" .Values.langfuse.postgres)) | quote }}
- name: NEXTAUTH_URL
  value: {{ .Values.langfuse.url | quote }}
- name: CLICKHOUSE_URL
  value: {{ printf "http://%s:8123" (include "kaas-qa.lfhost" (dict "root" . "name" "clickhouse" "store" .Values.langfuse.clickhouse)) | quote }}
- name: CLICKHOUSE_MIGRATION_URL
  value: {{ printf "clickhouse://%s:9000" (include "kaas-qa.lfhost" (dict "root" . "name" "clickhouse" "store" .Values.langfuse.clickhouse)) | quote }}
- name: CLICKHOUSE_USER
  value: langfuse
- name: CLICKHOUSE_CLUSTER_ENABLED
  value: "false"
- name: REDIS_HOST
  value: {{ include "kaas-qa.lfhost" (dict "root" . "name" "redis" "store" .Values.langfuse.redis) | quote }}
- name: REDIS_PORT
  value: "6379"
- name: LANGFUSE_S3_EVENT_UPLOAD_BUCKET
  value: langfuse
- name: LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT
  value: {{ printf "http://%s:9000" (include "kaas-qa.lfhost" (dict "root" . "name" "minio" "store" .Values.langfuse.minio)) | quote }}
- name: LANGFUSE_S3_EVENT_UPLOAD_REGION
  value: us-east-1
- name: LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE
  value: "true"
- name: LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID
  value: minio
- name: TELEMETRY_ENABLED
  value: "false"
{{- end -}}
