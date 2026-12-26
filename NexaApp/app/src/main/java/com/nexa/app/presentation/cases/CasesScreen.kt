package com.nexa.app.presentation.cases

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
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
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.data.remote.CaseDto
import com.nexa.app.di.ServiceLocator
import com.nexa.app.intelligence.Lens
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Banner
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.Line
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.NxIcons
import com.nexa.app.presentation.components.SeverityTag
import com.nexa.app.presentation.components.Tag
import com.nexa.app.presentation.components.TruthTag
import com.nexa.app.presentation.components.parseTime
import com.nexa.app.presentation.components.pretty
import com.nexa.app.presentation.components.relativeTime
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow

enum class CaseTab(val label: String) { OPEN("Open"), ALL("All"), MINE("My reports") }

data class CasesState(
    val items: List<CaseDto> = emptyList(),
    val loading: Boolean = false,
    val offline: Boolean = false,
    val loaded: Boolean = false,
)

class CasesViewModel(private val locator: ServiceLocator) : NxViewModel() {
    val state = MutableStateFlow(CasesState())
    val outbox = locator.outboxDao.observeCount()

    fun load(tab: CaseTab, category: String?) {
        state.value = state.value.copy(loading = true)
        launchSafe({ state.value = state.value.copy(loading = false, loaded = true) }) {
            if (tab == CaseTab.MINE) {
                if (!locator.session.isSignedIn) { state.value = CasesState(loaded = true); return@launchSafe }
                val r = locator.cloud.mySignals()
                state.value = CasesState(r.items.map { it.case }.distinctBy { it.id }, loaded = true)
            } else {
                val r = locator.cloud.cases(openOnly = tab == CaseTab.OPEN, category = category)
                state.value = CasesState(r.value.items, offline = r.fromCache, loaded = true)
            }
        }
    }
}

/** Where a case is in the loop, in plain words. */
fun statusColor(status: String) = when (status) {
    "RESOLVED", "CLOSED" -> Nx.Ok
    "PARTIALLY_RESOLVED", "MONITORING", "ACTION_TAKEN" -> Nx.Info
    "REOPENED", "UNRESOLVED", "BLOCKED" -> Nx.Danger
    "DETECTED", "VERIFYING" -> Nx.Warn
    else -> Nx.Violet
}

@Composable
fun StatusTag(status: String) {
    val c = statusColor(status)
    Tag(pretty(status).uppercase(), c, c.copy(alpha = 0.14f))
}

@Composable
fun CasesScreen(onOpenCase: (String) -> Unit) {
    val locator = LocalLocator.current
    val vm: CasesViewModel = viewModel { CasesViewModel(locator) }
    Messages(vm)
    val s by vm.state.collectAsState()
    val queued by vm.outbox.collectAsState(initial = 0)
    var tab by remember { mutableStateOf(CaseTab.OPEN) }
    var category by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(tab, category) { vm.load(tab, category) }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(title = { Text("Cases") }, colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black))
        Text(
            "Signal → case → organisation → response → action → outcome → your feedback. Every step is public.",
            style = MaterialTheme.typography.bodySmall, color = Nx.Muted, modifier = Modifier.padding(horizontal = 16.dp),
        )
        TabRow(
            selectedTabIndex = tab.ordinal, containerColor = Nx.Black, contentColor = Nx.Text,
            indicator = { pos -> TabRowDefaults.Indicator(Modifier.tabIndicatorOffset(pos[tab.ordinal]), color = Nx.Violet, height = 3.dp) },
            divider = { Line() },
        ) {
            CaseTab.entries.forEach { t -> Tab(selected = t == tab, onClick = { tab = t }, text = { Text(t.label, color = if (t == tab) Nx.Text else Nx.Muted) }) }
        }
        if (tab != CaseTab.MINE) {
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                FilterChip(selected = category == null, onClick = { category = null }, label = { Text("Everything") },
                    colors = FilterChipDefaults.filterChipColors(selectedContainerColor = Nx.VioletSoft, selectedLabelColor = Nx.Text))
                Lens.INDUSTRIES.forEach { c ->
                    FilterChip(selected = category == c, onClick = { category = c }, label = { Text(pretty(c)) },
                        colors = FilterChipDefaults.filterChipColors(selectedContainerColor = Nx.VioletSoft, selectedLabelColor = Nx.Text))
                }
            }
        }
        if (queued > 0) Banner("$queued report${if (queued == 1) "" else "s"} saved on this phone, waiting to upload", Nx.Warn)
        if (s.offline) Banner("Offline · showing saved cases", Nx.Warn)
        LazyColumn(Modifier.fillMaxSize()) {
            items(s.items, key = { it.id }) { c -> CaseRow(c) { onOpenCase(c.id) } }
            if (s.loading) item { LoadingRow() }
            if (s.loaded && !s.loading && s.items.isEmpty()) {
                item {
                    if (tab == CaseTab.MINE) EmptyState("No reports yet", "When a post describes a real problem, tap \"Report it\" — it becomes a tracked case.", NxIcons.Cases)
                    else EmptyState("No cases here", "Nothing reported in this view.", NxIcons.Cases)
                }
            }
        }
    }
}

@Composable
fun CaseRow(c: CaseDto, onClick: () -> Unit) {
    Column(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("#${c.caseNo}", style = MaterialTheme.typography.labelMedium, color = Nx.Muted)
            StatusTag(c.status)
            SeverityTag(c.severity)
            if (c.isDemo) TruthTag("DEMO")
            Spacer(Modifier.weight(1f))
            Text(relativeTime(parseTime(c.updatedAt)), style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
        }
        Text(c.title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = 4.dp))
        Row(Modifier.padding(top = 2.dp)) {
            Text(
                listOfNotNull(
                    pretty(c.category),
                    c.place.takeIf { it.isNotBlank() },
                    "${c.independentReports} voice${if (c.independentReports == 1) "" else "s"}",
                    "${pretty(c.confidence).lowercase()} confidence",
                ).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall, color = Nx.Muted,
            )
        }
        Text(
            c.entity?.let { "Assigned to ${it.name}" } ?: "Not yet assigned to an organisation",
            style = MaterialTheme.typography.bodySmall, color = if (c.entity != null) Nx.Text else Nx.Warn, modifier = Modifier.padding(top = 2.dp),
        )
        Spacer(Modifier.width(1.dp))
    }
    Line()
}
