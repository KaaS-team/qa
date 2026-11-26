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
