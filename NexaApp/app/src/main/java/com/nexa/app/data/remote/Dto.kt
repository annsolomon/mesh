package com.nexa.app.data.remote

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

// Mirrors the NEXA API contract (backend/src/routes/*). Every field has a default so an
// older app keeps working when the server adds fields or omits optional ones.

@Serializable
data class UserDto(
    val id: String = "",
    val handle: String = "",
    val name: String = "",
    val bio: String = "",
    val role: String = "USER",
    val verified: Boolean = false,
    val entityId: String? = null,
    val createdAt: String? = null,
)

@Serializable
data class SessionDto(val user: UserDto, val accessToken: String, val refreshToken: String)

@Serializable
data class EntityRefDto(val id: String = "", val name: String = "", val industry: String = "", val status: String? = null)

@Serializable
data class ApplicationDto(
    val id: String = "",
    val name: String = "",
    val industry: String = "",
    val status: String = "PENDING",
    @SerialName("review_note") val reviewNote: String = "",
)

@Serializable
data class MeDto(
    val id: String = "",
    val handle: String = "",
    val name: String = "",
    val bio: String = "",
    val role: String = "USER",
    val verified: Boolean = false,
    val entityId: String? = null,
    val email: String = "",
    val entity: EntityRefDto? = null,
    val application: ApplicationDto? = null,
) {
    fun toUser() = UserDto(id, handle, name, bio, role, verified, entityId)
}

@Serializable
data class ProfileStatsDto(val followers: Int = 0, val following: Int = 0, val posts: Int = 0, val signals: Int = 0)

@Serializable
data class ProfileDto(
    val id: String = "",
    val handle: String = "",
    val name: String = "",
    val bio: String = "",
    val role: String = "USER",
    val verified: Boolean = false,
    val entity: EntityRefDto? = null,
    val stats: ProfileStatsDto = ProfileStatsDto(),
    val followedByMe: Boolean = false,
    val createdAt: String? = null,
)

@Serializable
data class AuthorDto(
    val id: String? = null,
    val handle: String = "",
    val name: String = "",
    val verified: Boolean = false,
    val unclaimed: Boolean = false,
    /** Set when the post was written as an account (company, NGO, office, representative). */
    val account: AccountRefDto? = null,
    /** The account's Industry AI wrote this reply and nobody edited it. */
    val aiDrafted: Boolean = false,
)

@Serializable
data class AccountRefDto(val id: String = "", val kind: String = "ORGANIZATION")

// ── surveys ───────────────────────────────────────────────────────────
@Serializable
data class SurveyQuestionDto(
    val id: String = "",
    val type: String = "TEXT",          // CHOICE | RATING | TEXT
    val text: String = "",
    val options: List<String> = emptyList(),
)

@Serializable
data class SurveyAccountDto(val id: String = "", val name: String = "", val handle: String? = null, val kind: String? = null)

@Serializable
data class SurveyDto(
    val id: String,
    val entity: SurveyAccountDto = SurveyAccountDto(),
    val title: String = "",
    val description: String = "",
    val questions: List<SurveyQuestionDto> = emptyList(),
    val status: String = "OPEN",
    val closesAt: String? = null,
    val createdAt: String = "",
    val answered: Boolean = false,
    val responses: Int = 0,
)

@Serializable
data class SurveysDto(val items: List<SurveyDto> = emptyList())

@Serializable
data class SurveyAnswerReq(val answers: Map<String, JsonElement>)

@Serializable
data class SurveyAnsweredDto(val responses: Int = 0)

@Serializable
data class LensDto(
    val topic: String = "GENERAL",
    val intent: String = "OBSERVATION",
    val severity: String = "LOW",
    val sentiment: Double = 0.0,
    val signalSuggested: Boolean = false,
)

@Serializable
data class CountsDto(val likes: Int = 0, val replies: Int = 0, val reposts: Int = 0)

@Serializable
data class ViewerDto(val liked: Boolean = false, val bookmarked: Boolean = false)

@Serializable
data class PostDto(
    val id: String,
    val seq: Long? = null,
    val content: String = "",
    val visibility: String = "PUBLIC",
    val replyTo: String? = null,
    val mediaUrl: String? = null,
    val place: String? = null,
    val author: AuthorDto = AuthorDto(),
    val viaMesh: Boolean = false,
    val hopCount: Int = 0,
    val signature: String = "UNSIGNED",
    val lens: LensDto = LensDto(),
    val counts: CountsDto = CountsDto(),
    val viewer: ViewerDto = ViewerDto(),
    val caseId: String? = null,
    val isDemo: Boolean = false,
    val createdAt: String = "",
)

@Serializable
data class PageDto<T>(val items: List<T> = emptyList(), val nextCursor: String? = null)

@Serializable
data class PostCreatedDto(val post: PostDto, val created: Boolean = true)

@Serializable
data class PostDetailDto(val post: PostDto, val parent: PostDto? = null, val replies: List<PostDto> = emptyList())

@Serializable
data class CaseDto(
    val id: String,
    val caseNo: Long = 0,
    val title: String = "",
    val category: String = "",
    val severity: String = "MODERATE",
    val confidence: String = "LOW",
    val status: String = "DETECTED",
    val place: String = "",
    val independentReports: Int = 0,
    val entity: EntityRefDto? = null,
    val version: Int = 1,
    val isDemo: Boolean = false,
    val firstResponseAt: String? = null,
    val resolvedAt: String? = null,
    val createdAt: String = "",
    val updatedAt: String = "",
)

@Serializable
data class ActorDto(val type: String = "SYSTEM", val label: String = "")

@Serializable
data class TimelineDto(val id: Long = 0, val kind: String = "", val actor: ActorDto = ActorDto(), val message: String = "", val at: String = "")

@Serializable
data class ReportDto(
    val id: String = "",
    val title: String = "",
    val severity: String = "",
    val place: String = "",
    val postId: String? = null,
    val excerpt: String? = null,
    val at: String = "",
)

@Serializable
data class FeedbackDto(
    val yes: Int = 0,
    val partial: Int = 0,
    val no: Int = 0,
    val unsure: Int = 0,
    val mine: String? = null,
    val open: Boolean = false,
)

@Serializable
data class CaseDetailDto(
    val case: CaseDto,
    val timeline: List<TimelineDto> = emptyList(),
    val reports: List<ReportDto> = emptyList(),
    val feedback: FeedbackDto = FeedbackDto(),
)

@Serializable
data class MySignalDto(val signalId: String, val signalTitle: String = "", val case: CaseDto)

@Serializable
data class SignalCreatedDto(val signalId: String, val caseId: String? = null, val created: Boolean = true, val case: CaseDto? = null)

@Serializable
data class NotificationDto(
    val id: Long,
    val kind: String = "",
    val title: String = "",
    val body: String = "",
    val ref: String? = null,
    val read: Boolean = false,
    val createdAt: String = "",
)

@Serializable
data class NotificationsDto(val unread: Int = 0, val items: List<NotificationDto> = emptyList())

@Serializable
data class PulseTotalsDto(
    val voices: Int = 0,
    val posts: Int = 0,
    @SerialName("mesh_posts") val meshPosts: Int = 0,
    @SerialName("issue_posts") val issuePosts: Int = 0,
    val meshShare: Double = 0.0,
)

@Serializable
data class SeriesPointDto(
    val bucket: String = "",
    val voices: Int = 0,
    val posts: Int = 0,
    val sentiment: Double = 0.0,
    val signals: Int = 0,
    val z: Double = 0.0,
    val peak: Boolean = false,
)

@Serializable
data class DriverDto(val topic: String = "", val voices: Int = 0, val place: String? = null)

@Serializable
data class PeakDto(val bucket: String = "", val voices: Int = 0, val baseline: Double = 0.0, val z: Double = 0.0, val drivers: List<DriverDto> = emptyList())

@Serializable
data class TopicDto(
    val topic: String = "",
    val voices: Int = 0,
    val shareOfVoice: Double = 0.0,
    val momentum: Double = 0.0,
    val sentiment: Double = 0.0,
    val issuePosts: Int = 0,
)

@Serializable
data class PlaceDto(val place: String = "", val voices: Int = 0, @SerialName("issue_posts") val issuePosts: Int = 0)

@Serializable
data class PulseDto(
    val window: String = "7d",
    val bucket: String = "hour",
    val totals: PulseTotalsDto = PulseTotalsDto(),
    val series: List<SeriesPointDto> = emptyList(),
    val peaks: List<PeakDto> = emptyList(),
    val topics: List<TopicDto> = emptyList(),
    val places: List<PlaceDto> = emptyList(),
    val method: String = "",
)

@Serializable
data class UnheardDto(
    val id: String = "",
    @SerialName("case_no") val caseNo: Long = 0,
    val title: String = "",
    val category: String = "",
    val severity: String = "",
    @SerialName("independent_reports") val independentReports: Int = 0,
    val place: String = "",
)

@Serializable
data class ResponsivenessDto(
    val cases: Int = 0,
    val responded: Int = 0,
    val resolved: Int = 0,
    val responseRate: Double = 0.0,
    val resolutionRate: Double = 0.0,
    val reopenRate: Double = 0.0,
    val medianHoursToRespond: Double? = null,
    val medianHoursToResolve: Double? = null,
    val unheard: List<UnheardDto> = emptyList(),
    val note: String = "",
)

@Serializable
data class SearchCaseDto(
    val id: String = "",
    @SerialName("case_no") val caseNo: Long = 0,
    val title: String = "",
    val category: String = "",
    val status: String = "",
    @SerialName("independent_reports") val independentReports: Int = 0,
)

@Serializable
data class EntityDto(
    val id: String = "",
    val name: String = "",
    val industry: String = "",
    @SerialName("service_area") val serviceArea: String = "",
)

@Serializable
data class SearchDto(
    val people: List<UserDto> = emptyList(),
    val posts: List<PostDto> = emptyList(),
    val cases: List<SearchCaseDto> = emptyList(),
    val entities: List<EntityDto> = emptyList(),
)

@Serializable
data class SyncItemDto(val id: String? = null, val status: String = "", val reason: String? = null, val caseId: String? = null)

@Serializable
data class SyncResultDto(
    val posts: List<SyncItemDto> = emptyList(),
    val signals: List<SyncItemDto> = emptyList(),
    val actions: List<SyncItemDto> = emptyList(),
)

@Serializable
data class MediaDto(val url: String = "", val path: String = "")

@Serializable
data class FeedbackResultDto(val reopen: String? = null)

@Serializable
data class OkDto(val ok: Boolean = true)

// ── request bodies ──

@Serializable
data class LoginReq(val login: String, val password: String, val deviceId: String? = null)

@Serializable
data class RegisterReq(val handle: String, val displayName: String, val email: String, val password: String, val deviceId: String? = null)

@Serializable
data class RefreshReq(val refreshToken: String)

@Serializable
data class DeviceReq(val deviceId: String, val publicKey: String?, val platform: String = "android", val appVersion: String = "")

@Serializable
data class CreatePostReq(
    val id: String,
    val content: String,
    val visibility: String = "PUBLIC",
    val replyTo: String? = null,
    val mediaUrl: String? = null,
    val place: String? = null,
    val lat: Double? = null,
    val lng: Double? = null,
    val createdAt: Long? = null,
)

/** Posts pushed through /sync/push — own posts AND posts relayed over the mesh. */
@Serializable
data class SyncPostReq(
    val id: String,
    val content: String,
    val createdAt: Long,
    val senderId: String,
    val authorLabel: String? = null,
    val hopCount: Int = 0,
    val signature: String? = null,
    val publicKey: String? = null,
    val place: String? = null,
    val lat: Double? = null,
    val lng: Double? = null,
)

@Serializable
data class SignalReq(
    val id: String,
    val postId: String? = null,
    val category: String,
    val severity: String = "MODERATE",
    val title: String,
    val summary: String = "",
    val place: String = "",
    val lat: Double? = null,
    val lng: Double? = null,
    val visibility: String = "PUBLIC",
)

@Serializable
data class ActionReq(val id: String, val type: String, val postId: String)

@Serializable
data class SyncPushReq(
    val deviceId: String,
    val posts: List<SyncPostReq> = emptyList(),
    val signals: List<SignalReq> = emptyList(),
    val actions: List<ActionReq> = emptyList(),
)

@Serializable
data class FeedbackReq(val verdict: String, val comment: String? = null)

@Serializable
data class ProfilePatchReq(val displayName: String? = null, val bio: String? = null)

@Serializable
data class ApplyReq(
    val name: String,
    val industry: String,
    val description: String = "",
    val serviceArea: String = "",
    val website: String = "",
    /** COMPANY | NGO | GOVERNMENT | REPRESENTATIVE | ORGANIZATION */
    val kind: String = "ORGANIZATION",
    /** The @handle people use to tag the account; the server picks one when empty. */
    val handle: String? = null,
)
