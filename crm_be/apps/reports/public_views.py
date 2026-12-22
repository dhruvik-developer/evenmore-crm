"""
Public, unauthenticated endpoints (api.md §5.3, §9.7, §10.6, §11.5).

These are the only routes outside the tenant-scoped API. Each resolves its own
tenant from the token or slug it was given -- never from a header the caller
controls -- and every one is rate-limited, because an opaque token is not a
rate limit.
"""
import hashlib
from datetime import timedelta

from django.db import transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.audit import request_ip
from apps.core.exceptions import Codes, Conflict, NotFound, ValidationFailed
from apps.core.money import round2
from apps.core.permissions import AllowPublic
from apps.core.tenancy import set_current_client_id, bypass_rls_context
from apps.core.throttling import (
    PublicEndpointThrottle,
    PublicWriteThrottle,
    SafeAnonRateThrottle,
)


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


class PublicView(APIView):
    authentication_classes = []
    permission_classes = [AllowPublic]
    throttle_classes = [SafeAnonRateThrottle, PublicEndpointThrottle]


class PublicWriteView(PublicView):
    throttle_classes = [SafeAnonRateThrottle, PublicWriteThrottle]


# ---------------------------------------------------------------------------
# Public lead forms (api.md §9.7)
# ---------------------------------------------------------------------------
class PublicFormView(PublicView):
    """``GET /public/forms/{form_id}/`` -- the form schema."""

    def get(self, request, form_id):
        from apps.crm.models import Form

        with bypass_rls_context():
            form = Form.objects.filter(
                pk=form_id, is_published=True, is_active=True, deleted_at__isnull=True
            ).first()
        if form is None:
            raise NotFound("This form is not available.")
        set_current_client_id(form.client_id)
        return Response({"id": str(form.id), "name": form.name, "schema": form.schema})


class PublicFormSubmitView(PublicWriteView):
    """``POST /public/forms/{form_id}/submit/`` -- creates a lead."""

    def post(self, request, form_id):
        from apps.core.numbering import allocate_number
        from apps.crm.models import Form, FormSubmission, Lead, Stage
        from apps.crm.services import run_stage_automation

        with bypass_rls_context():
            form = Form.objects.filter(
                pk=form_id, is_published=True, is_active=True, deleted_at__isnull=True
            ).select_related("client").first()
        if form is None:
            raise NotFound("This form is not available.")
        set_current_client_id(form.client_id)

        payload = request.data if isinstance(request.data, dict) else {}
        name = (payload.get("name") or payload.get("fullName") or "").strip()
        if not name:
            raise ValidationFailed(
                "Please tell us your name.", field_errors={"name": ["Required."]}
            )

        stage = Stage.objects.filter(
            client_id=form.client_id, is_active=True, deleted_at__isnull=True
        ).order_by("sequence").first()
        if stage is None:
            raise NotFound("This form is not accepting submissions.")

        with transaction.atomic():
            lead = Lead.objects.create(
                client_id=form.client_id,
                lead_number=allocate_number(form.client, "LEAD"),
                name=name,
                company=payload.get("company"),
                phone=payload.get("phone"),
                email=payload.get("email"),
                city=payload.get("city"),
                state=payload.get("state"),
                country=payload.get("country"),
                job_title=payload.get("jobTitle"),
                stage=stage,
                custom_values=payload,
            )
            FormSubmission.objects.create(
                client_id=form.client_id,
                form=form,
                payload=payload,
                lead=lead,
                ip=request_ip(request),
                user_agent=request.META.get("HTTP_USER_AGENT", "")[:500],
            )
            run_stage_automation(lead, stage, user=None)

        # The public caller gets an acknowledgement, never the lead record.
        return Response(
            {"received": True, "reference": lead.lead_number},
            status=status.HTTP_201_CREATED,
        )


# Hidden: Career Portal out of scope (Sweven spec) -- restore by uncommenting this block.
# # ---------------------------------------------------------------------------
# # Public career portal (api.md §11.5)
# # ---------------------------------------------------------------------------
# class PublicCareersListView(PublicView):
#     def get(self, request):
#         from apps.hrms.models import Job

#         jobs = Job.objects.filter(
#             is_published=True, status="Open", deleted_at__isnull=True
#         ).select_related("department", "location")
#         return Response(
#             {
#                 "results": [
#                     {
#                         "id": str(job.id),
#                         "slug": job.slug,
#                         "title": job.title,
#                         "department": job.department.name if job.department_id else None,
#                         "location": job.location.name if job.location_id else None,
#                         "employmentType": job.employment_type,
#                         "experienceRange": job.experience_range,
#                         "publishedAt": job.published_at,
#                     }
#                     for job in jobs
#                 ]
#             }
#         )


# Hidden: Career Portal out of scope (Sweven spec) -- restore by uncommenting this block.
# class PublicCareerDetailView(PublicView):
#     def get(self, request, job_id):
#         from apps.hrms.models import Job, ScreeningQuestion

#         job = Job.objects.filter(
#             is_published=True, status="Open", deleted_at__isnull=True
#         ).filter(slug=job_id).select_related("department", "location").first()
#         if job is None:
#             job = Job.objects.filter(
#                 pk=job_id, is_published=True, status="Open", deleted_at__isnull=True
#             ).select_related("department", "location").first()
#         if job is None:
#             raise NotFound("This role is no longer open.")

#         set_current_client_id(job.client_id)
#         questions = ScreeningQuestion.objects.filter(
#             client_id=job.client_id, deleted_at__isnull=True, is_active=True
#         ).filter(models_q(job)).order_by("sort_order")

#         return Response(
#             {
#                 "id": str(job.id),
#                 "slug": job.slug,
#                 "title": job.title,
#                 "department": job.department.name if job.department_id else None,
#                 "location": job.location.name if job.location_id else None,
#                 "employmentType": job.employment_type,
#                 "experienceRange": job.experience_range,
#                 "salaryRange": job.salary_range,
#                 "description": job.description,
#                 "openings": job.openings,
#                 "questions": [
#                     {
#                         "id": str(question.id),
#                         "question": question.question,
#                         "type": question.type,
#                         "options": question.options,
#                     }
#                     for question in questions
#                 ],
#             }
#         )


# Hidden: Career Portal out of scope (Sweven spec) -- restore by uncommenting this block.
# def models_q(job):
#     """Global questions (``job_id is null``) plus this role's own."""
#     from django.db.models import Q

#     return Q(job__isnull=True) | Q(job=job)


# Hidden: Career Portal out of scope (Sweven spec) -- restore by uncommenting this block.
# class PublicCareerApplyView(PublicWriteView):
#     """``POST /public/careers/{jobId}/apply/`` -- application + résumé."""

#     def post(self, request, job_id):
#         from apps.hrms.models import (
#             Application,
#             Candidate,
#             Job,
#             ScreeningAnswer,
#             ScreeningQuestion,
#         )

#         job = Job.objects.filter(
#             is_published=True, status="Open", deleted_at__isnull=True
#         ).filter(slug=job_id).first()
#         if job is None:
#             job = Job.objects.filter(
#                 pk=job_id, is_published=True, status="Open", deleted_at__isnull=True
#             ).first()
#         if job is None:
#             raise NotFound("This role is no longer open.")
#         set_current_client_id(job.client_id)

#         name = (request.data.get("name") or "").strip()
#         email = (request.data.get("email") or "").strip()
#         if not name or not email:
#             raise ValidationFailed(
#                 "Name and email are required.",
#                 field_errors={
#                     **({} if name else {"name": ["Required."]}),
#                     **({} if email else {"email": ["Required."]}),
#                 },
#             )

#         with transaction.atomic():
#             candidate = Candidate.objects.filter(
#                 client_id=job.client_id, email__iexact=email, deleted_at__isnull=True
#             ).first()
#             if candidate is None:
#                 candidate = Candidate.objects.create(
#                     client_id=job.client_id,
#                     name=name,
#                     email=email,
#                     phone=request.data.get("phone"),
#                     resume_file_id=request.data.get("resumeFileId"),
#                     source="careers_portal",
#                     current_ctc=request.data.get("currentCtc") or None,
#                     expected_ctc=request.data.get("expectedCtc") or None,
#                     notice_period_days=request.data.get("noticePeriodDays") or None,
#                     stage="Applied",
#                 )

#             application, created = Application.objects.get_or_create(
#                 client_id=job.client_id,
#                 candidate=candidate,
#                 job=job,
#                 defaults={"stage": "Applied"},
#             )
#             if not created:
#                 raise Conflict(
#                     "You have already applied for this role.",
#                     code=Codes.ALREADY_DONE,
#                 )

#             answers = request.data.get("answers") or {}
#             if answers:
#                 questions = {
#                     str(question.id): question
#                     for question in ScreeningQuestion.objects.filter(
#                         client_id=job.client_id, pk__in=list(answers.keys())
#                     )
#                 }
#                 ScreeningAnswer.objects.bulk_create(
#                     [
#                         ScreeningAnswer(
#                             client_id=job.client_id,
#                             application=application,
#                             question=question,
#                             answer=str(answers.get(question_id, "")),
#                         )
#                         for question_id, question in questions.items()
#                     ]
#                 )

#         return Response(
#             {"received": True, "reference": str(application.id)},
#             status=status.HTTP_201_CREATED,
#         )


# Hidden: Career Portal out of scope (Sweven spec) -- restore by uncommenting this block.
# class PublicUploadUrlView(PublicWriteView):
#     """A résumé upload slot for the careers portal.

#     Scoped to ``resume`` only, so an unauthenticated caller cannot mint an
#     upload URL for a PMS proof or an HR document.
#     """

#     def post(self, request, job_id):
#         from django.conf import settings as django_settings

#         from apps.core import files as file_service
#         from apps.core.models import File
#         from apps.hrms.models import Job

#         job = Job.objects.filter(
#             is_published=True, status="Open", deleted_at__isnull=True
#         ).filter(slug=job_id).first()
#         if job is None:
#             job = Job.objects.filter(
#                 pk=job_id, is_published=True, status="Open", deleted_at__isnull=True
#             ).first()
#         if job is None:
#             raise NotFound("This role is no longer open.")

#         content_type, size = file_service.validate_upload_request(
#             file_name=request.data.get("fileName"),
#             content_type=request.data.get("contentType"),
#             size=request.data.get("size"),
#             scope="resume",
#         )
#         row = File.objects.create(
#             client_id=job.client_id,
#             scope="resume",
#             storage_key=file_service.build_storage_key(
#                 job.client_id, "resume", request.data.get("fileName")
#             ),
#             file_name=request.data.get("fileName"),
#             content_type=content_type,
#             file_size=size,
#             status="pending",
#         )
#         token = file_service.sign_upload(row.id)
#         return Response(
#             {
#                 "fileId": str(row.id),
#                 "uploadUrl": request.build_absolute_uri(
#                     f"{django_settings.API_BASE_PATH}/files/{row.id}/upload/?token={token}"
#                 ),
#                 "expiresAt": timezone.now()
#                 + timedelta(seconds=django_settings.UPLOAD_URL_TTL_SECONDS),
#             },
#             status=status.HTTP_201_CREATED,
#         )
