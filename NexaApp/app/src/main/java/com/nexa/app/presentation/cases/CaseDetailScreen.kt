package com.nexa.app.presentation.cases

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.data.remote.CaseDetailDto
import com.nexa.app.data.remote.TimelineDto
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Banner
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.Line
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.SectionTitle
import com.nexa.app.presentation.components.SeverityTag
import com.nexa.app.presentation.components.StatTile
import com.nexa.app.presentation.components.Tag
import com.nexa.app.presentation.components.TruthTag
import com.nexa.app.presentation.components.VerifiedBadge
import com.nexa.app.presentation.components.parseTime
import com.nexa.app.presentation.components.pretty
import com.nexa.app.presentation.components.relativeTime
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow

data class CaseState(val detail: CaseDetailDto? = null, val loading: Boolean = true, val offline: Boolean = false, val sending: Boolean = false)

class CaseDetailViewModel(private val locator: ServiceLocator, private val id: String) : NxViewModel() {
    val state = MutableStateFlow(CaseState())

    fun load() = launchSafe({ state.value = state.value.copy(loading = false) }) {
        val r = locator.cloud.case(id)
        state.value = CaseState(r.value, loading = false, offline = r.fromCache)
    }

    fun feedback(verdict: String, comment: String) = launchSafe({ state.value = state.value.copy(sending = false) }) {
        state.value = state.value.copy(sending = true)
        val r = locator.cloud.feedback(id, verdict, comment.ifBlank { null })
        say(
            when (r.reopen) {
                "REOPENED" -> "Thanks — enough people agree, so the case was reopened."
                "SUGGESTED" -> "Thanks — reviewers have been asked to reopen this case."
                else -> "Thanks — your feedback is part of the public record."
            },
        )
        load()
    }
}

/** The civic loop, in order. Used for the progress rail. */
private val LOOP = listOf(
    "Reported" to setOf("DETECTED", "VERIFYING"),
    "Assigned" to setOf("ROUTED"),
    "Acknowledged" to setOf("ACKNOWLEDGED", "IN_PROGRESS", "BLOCKED"),
    "Action taken" to setOf("ACTION_TAKEN", "MONITORING"),
    "Outcome" to setOf("RESOLVED", "PARTIALLY_RESOLVED", "UNRESOLVED", "CLOSED", "REOPENED"),
)

@Composable
fun CaseDetailScreen(id: String, onBack: () -> Unit, onOpenPost: (String) -> Unit, onSignIn: () -> Unit) {
    val locator = LocalLocator.current
    val vm: CaseDetailViewModel = viewModel(key = "case-$id") { CaseDetailViewModel(locator, id) }
    Messages(vm)
    val user by locator.session.user.collectAsState()
    val s by vm.state.collectAsState()
    LaunchedEffect(id) { vm.load() }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text(s.detail?.case?.let { "Case #${it.caseNo}" } ?: "Case") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.Outlined.ArrowBack, contentDescription = "Back") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        val d = s.detail
        if (d == null) {
            if (s.loading) LoadingRow() else EmptyState("Case unavailable", "Check your connection and try again.", action = "Retry") { vm.load() }
        } else {
            val c = d.case
            if (s.offline) Banner("Offline · saved copy", Nx.Warn)
            LazyColumn(Modifier.fillMaxSize()) {
                item {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            StatusTag(c.status)
                            SeverityTag(c.severity)
                            Tag(pretty(c.category))
                            if (c.isDemo) TruthTag("DEMO")
                        }
                        Text(c.title, style = MaterialTheme.typography.headlineSmall)
                        if (c.place.isNotBlank()) Text("📍 ${c.place}", style = MaterialTheme.typography.bodyMedium, color = Nx.Muted)
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (c.entity != null) {
                                Text("Assigned to ", color = Nx.Muted, style = MaterialTheme.typography.bodyMedium)
                                Text(c.entity.name, style = MaterialTheme.typography.titleSmall)
                                Spacer(Modifier.width(4.dp)); VerifiedBadge(14.dp)
                            } else {
                                Text("Waiting to be assigned to a verified organisation", color = Nx.Warn, style = MaterialTheme.typography.bodyMedium)
                            }
                        }
                    }
                }
                item { ProgressRail(c.status) }
                item {
                    Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        StatTile("Independent voices", c.independentReports.toString(), Modifier.weight(1f), accent = Nx.Violet)
                        StatTile("Confidence", pretty(c.confidence), Modifier.weight(1f), hint = "grows with more reports")
                    }
                }
                item { SectionTitle("Timeline") }
                itemsIndexed(d.timeline, key = { _, e -> e.id }) { i, e -> TimelineRow(e, last = i == d.timeline.lastIndex) }
                item {
                    FeedbackBlock(
                        open = d.feedback.open, mine = d.feedback.mine, yes = d.feedback.yes, partial = d.feedback.partial, no = d.feedback.no,
                        signedIn = user != null, sending = s.sending, onSignIn = onSignIn, onSend = vm::feedback,
                    )
                }
                if (d.reports.isNotEmpty()) {
                    item { SectionTitle("Reports (${d.reports.size})") }
                    itemsIndexed(d.reports, key = { _, r -> r.id }) { _, r ->
                        Column(
                            Modifier.fillMaxWidth().clickable(enabled = r.postId != null) { r.postId?.let(onOpenPost) }.padding(horizontal = 16.dp, vertical = 10.dp),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(r.title, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                                Text(relativeTime(parseTime(r.at)), style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
                            }
                            r.excerpt?.let { Text("“$it”", style = MaterialTheme.typography.bodyMedium, color = Nx.Muted, maxLines = 3) }
                        }
                        Line()
                    }
                    item { Text("Reporters are never identified here, to organisations, or to AI.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted, modifier = Modifier.padding(16.dp)) }
                }
                item { Spacer(Modifier.height(32.dp)) }
            }
        }
    }
}

@Composable
private fun ProgressRail(status: String) {
    val current = LOOP.indexOfFirst { status in it.second }.coerceAtLeast(0)
    val bad = status in setOf("UNRESOLVED", "REOPENED", "BLOCKED")
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalAlignment = Alignment.Top) {
        LOOP.forEachIndexed { i, (label, _) ->
            val reached = i <= current
            val color = when {
                !reached -> Nx.Line
                i == current && bad -> Nx.Danger
                else -> Nx.Violet
            }
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)).background(color))
                Text(
                    label, style = MaterialTheme.typography.labelSmall, color = if (reached) Nx.Text else Nx.Muted,
                    modifier = Modifier.padding(top = 6.dp, start = 2.dp, end = 2.dp),
                )
            }
            if (i < LOOP.lastIndex) Spacer(Modifier.width(4.dp))
        }
    }
}

@Composable
private fun TimelineRow(e: TimelineDto, last: Boolean) {
    val (dot, label) = when (e.kind) {
        "CREATED" -> Nx.Warn to "Case opened"
        "REPORT_ADDED" -> Nx.Warn to "More people reported"
        "ROUTED" -> Nx.Violet to "Assigned"
        "RESPONSE" -> Nx.Ok to "Official response"
        "ACTION" -> Nx.Info to "Action"
        "OUTCOME" -> Nx.Ok to "Outcome"
        "STATUS" -> Nx.Muted to "Status"
        "FEEDBACK" -> Nx.Violet to "Community feedback"
        "REOPEN_SUGGESTED" -> Nx.Danger to "Reopen requested"
        else -> Nx.Muted to pretty(e.kind)
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 16.dp)) {
        Column(Modifier.width(20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.padding(top = 4.dp).size(12.dp).clip(CircleShape).background(dot))
            if (!last) Box(Modifier.width(2.dp).height(52.dp).background(Nx.Line))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f).padding(bottom = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(label, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                Text(relativeTime(parseTime(e.at)), style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
            }
            val who = when (e.actor.type) {
                "ENTITY" -> e.actor.label
                "ADMIN" -> "NEXA review team"
                "SYSTEM" -> e.actor.label.ifBlank { "NEXA" }
                "USER" -> "Community"
                else -> e.actor.label
            }
            if (who.isNotBlank()) Text(who, style = MaterialTheme.typography.labelMedium, color = if (e.actor.type == "ENTITY") Nx.Violet else Nx.Muted)
            if (e.message.isNotBlank()) Text(e.message, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun FeedbackBlock(
    open: Boolean, mine: String?, yes: Int, partial: Int, no: Int,
    signedIn: Boolean, sending: Boolean, onSignIn: () -> Unit, onSend: (String, String) -> Unit,
) {
    var comment by remember { mutableStateOf("") }
    Column(
        Modifier.padding(16.dp).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Nx.Surface).border(0.6.dp, Nx.Line, RoundedCornerShape(16.dp)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text("Did it actually get better?", style = MaterialTheme.typography.titleMedium)
        if (yes + partial + no > 0) {
            Text("$yes say yes · $partial say partly · $no say no", style = MaterialTheme.typography.bodyMedium, color = Nx.Muted)
        }
        when {
            !open -> Text("Feedback opens once an organisation reports action or an outcome.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
            !signedIn -> PillButton("Sign in to give feedback", filled = false, onClick = onSignIn)
            else -> {
                if (mine != null) Text("You said: ${pretty(mine)}. You can change it.", style = MaterialTheme.typography.bodySmall, color = Nx.Violet)
                OutlinedTextField(comment, { comment = it.take(280) }, label = { Text("What did you see? (optional)") }, modifier = Modifier.fillMaxWidth())
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("YES" to "Yes", "PARTIAL" to "Partly", "NO" to "No").forEach { (v, l) ->
                        PillButton(l, modifier = Modifier.weight(1f), filled = mine == v, enabled = !sending) { onSend(v, comment) }
                    }
                }
                Text("If most people say \"No\", the case is sent back for review. Your answer is counted once.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
            }
        }
    }
}

