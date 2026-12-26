package com.nexa.app.presentation.alerts

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.data.remote.NotificationDto
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Banner
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.Line
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.NxIcons
import com.nexa.app.presentation.components.parseTime
import com.nexa.app.presentation.components.relativeTime
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow

data class AlertsState(val items: List<NotificationDto> = emptyList(), val loading: Boolean = false, val offline: Boolean = false, val loaded: Boolean = false)

class NotificationsViewModel(private val locator: ServiceLocator) : NxViewModel() {
    val state = MutableStateFlow(AlertsState())

    fun load() {
        if (!locator.session.isSignedIn) return
        state.value = state.value.copy(loading = true)
        launchSafe({ state.value = state.value.copy(loading = false, loaded = true) }) {
            val r = locator.cloud.notifications()
            state.value = AlertsState(r.value.items, loading = false, offline = r.fromCache, loaded = true)
        }
    }

    fun markAllRead() = launchSafe {
        locator.cloud.markNotificationsRead()
        state.value = state.value.copy(items = state.value.items.map { it.copy(read = true) })
    }
}

@Composable
fun NotificationsScreen(onOpenRef: (String) -> Unit, onSignIn: () -> Unit, onOpenSurveys: () -> Unit = {}) {
    val locator = LocalLocator.current
    val vm: NotificationsViewModel = viewModel { NotificationsViewModel(locator) }
    Messages(vm)
    val user by locator.session.user.collectAsState()
    val s by vm.state.collectAsState()
    LaunchedEffect(user?.id) { vm.load() }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text("Alerts") },
            actions = {
                if (user != null) TextButton(onClick = onOpenSurveys) { Text("Surveys", color = Nx.Violet) }
                if (s.items.any { !it.read }) TextButton(onClick = { vm.markAllRead() }) { Text("Mark all read", color = Nx.Violet) }
            },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        if (user == null) {
            EmptyState("Sign in for alerts", "Get told when an organisation responds to something you reported, and when people reply to you.", Icons.Outlined.Notifications, "Sign in", onSignIn)
        } else {
            if (s.offline) Banner("Offline · showing saved alerts", Nx.Warn)
            LazyColumn(Modifier.fillMaxSize()) {
                items(s.items, key = { it.id }) { n -> NotificationRow(n) { n.ref?.let(onOpenRef) } }
                if (s.loading) item { LoadingRow() }
                if (s.loaded && s.items.isEmpty()) item { EmptyState("No alerts yet", "Updates on your reports and conversations show up here.") }
            }
        }
    }
}

@Composable
private fun NotificationRow(n: NotificationDto, onClick: () -> Unit) {
    val (icon, tint) = when (n.kind) {
        "LIKE" -> Icons.Filled.Favorite to Nx.Like
        "FOLLOW" -> Icons.Outlined.Person to Nx.Info
        "OFFICIAL_RESPONSE" -> Icons.Outlined.CheckCircle to Nx.Ok
        "CASE_UPDATE" -> NxIcons.Cases to Nx.Violet
        "VERIFICATION" -> Icons.Outlined.CheckCircle to Nx.Violet
        "REPLY", "ACCOUNT_REPLY" -> NxIcons.Reply to Nx.Info
        "SURVEY" -> Icons.Outlined.CheckCircle to Nx.Warn
        else -> Icons.Outlined.Notifications to Nx.Muted
    }
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).background(if (n.read) Nx.Black else Nx.VioletSoft.copy(alpha = 0.08f)).padding(16.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(26.dp))
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(n.title, style = MaterialTheme.typography.titleSmall)
            if (n.body.isNotBlank()) Text(n.body, style = MaterialTheme.typography.bodyMedium, color = Nx.Muted, maxLines = 3)
            Text(relativeTime(parseTime(n.createdAt)), style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
        }
        if (!n.read) Spacer(Modifier.size(8.dp).clip(CircleShape).background(Nx.Violet))
    }
    Line()
}
