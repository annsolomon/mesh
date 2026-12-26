package com.nexa.app.presentation

import android.content.Context
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.nexa.app.data.remote.SignalReq
import com.nexa.app.data.remote.friendly
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.components.FeedItem
import com.nexa.app.presentation.components.SignalDraft
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.util.UUID

val LocalLocator = staticCompositionLocalOf<ServiceLocator> { error("ServiceLocator not provided") }
val LocalSnack = staticCompositionLocalOf<(String) -> Unit> { {} }

/** Base ViewModel: every failure becomes a friendly one-line message, never a crash. */
abstract class NxViewModel : ViewModel() {
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message

    fun say(text: String) { _message.value = text }
    fun consumeMessage() { _message.value = null }

    protected fun launchSafe(onError: (Exception) -> Unit = {}, block: suspend () -> Unit): Job = viewModelScope.launch {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _message.value = e.friendly()
            onError(e)
        }
    }
}

/** Shows a ViewModel's messages in the app-wide snackbar. */
@Composable
fun Messages(vm: NxViewModel) {
    val snack = LocalSnack.current
    val msg by vm.message.collectAsState()
    LaunchedEffect(msg) {
        msg?.let { snack(it); vm.consumeMessage() }
    }
}

/** Turns a confirmed SignalDraft into a queued report (uploaded now if online). */
suspend fun ServiceLocator.submitSignal(draft: SignalDraft, lat: Double? = null, lng: Double? = null): String {
    val req = SignalReq(
        id = UUID.randomUUID().toString(),
        postId = draft.postId,
        category = draft.category,
        severity = draft.severity,
        title = draft.title,
        summary = draft.summary,
        place = draft.place,
        lat = lat,
        lng = lng,
        visibility = if (draft.restricted) "RESTRICTED" else "PUBLIC",
    )
    cloud.reportSignal(req)
    return when {
        !session.isSignedIn -> "Report saved on this phone. Sign in to send it."
        sync.status.value.cloudReachable == false -> "You're offline — the report will be sent when you're connected."
        else -> "Reported. You'll be notified as it moves."
    }
}

fun ServiceLocator.isMine(item: FeedItem): Boolean =
    item.origin != com.nexa.app.presentation.components.Origin.CLOUD || (item.authorId != null && item.authorId == session.user.value?.id)

fun shareText(context: Context, item: FeedItem) {
    val text = "${item.authorName} on NEXA: ${item.content}"
    val intent = Intent(Intent.ACTION_SEND).apply {
        type = "text/plain"
        putExtra(Intent.EXTRA_TEXT, text)
    }
    context.startActivity(Intent.createChooser(intent, "Share post").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}
