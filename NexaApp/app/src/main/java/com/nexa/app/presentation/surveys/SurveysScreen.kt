package com.nexa.app.presentation.surveys

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowBack
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.FilterChip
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
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.nexa.app.data.remote.SurveyDto
import com.nexa.app.data.remote.SurveyQuestionDto
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.LocalLocator
import com.nexa.app.presentation.Messages
import com.nexa.app.presentation.NxViewModel
import com.nexa.app.presentation.components.Banner
import com.nexa.app.presentation.components.EmptyState
import com.nexa.app.presentation.components.Line
import com.nexa.app.presentation.components.LoadingRow
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.parseTime
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive

data class SurveysState(
    val items: List<SurveyDto> = emptyList(),
    val loading: Boolean = false,
    val loaded: Boolean = false,
    val offline: Boolean = false,
    val sending: String? = null,
)

class SurveysViewModel(private val locator: ServiceLocator) : NxViewModel() {
    val state = MutableStateFlow(SurveysState())

    fun load() {
        if (!locator.session.isSignedIn) return
        state.value = state.value.copy(loading = true)
        launchSafe({ state.value = state.value.copy(loading = false, loaded = true) }) {
            val r = locator.cloud.surveys()
            state.value = SurveysState(r.value.items, loading = false, loaded = true, offline = r.fromCache)
        }
    }

    fun answer(survey: SurveyDto, answers: Map<String, JsonElement>) {
        if (answers.isEmpty()) { say("Answer at least one question"); return }
        state.value = state.value.copy(sending = survey.id)
        launchSafe({ state.value = state.value.copy(sending = null) }) {
            val r = locator.cloud.answerSurvey(survey.id, answers)
            say("Thanks — ${r.responses} ${if (r.responses == 1) "person has" else "people have"} answered. Each person counts once.")
            state.value = state.value.copy(
                sending = null,
                items = state.value.items.map { if (it.id == survey.id) it.copy(answered = true) else it },
            )
        }
    }
}

@Composable
fun SurveysScreen(onBack: () -> Unit, onSignIn: () -> Unit) {
    val locator = LocalLocator.current
    val vm: SurveysViewModel = viewModel { SurveysViewModel(locator) }
    Messages(vm)
    val user by locator.session.user.collectAsState()
    val s by vm.state.collectAsState()
    LaunchedEffect(user?.id) { vm.load() }
    var open by remember { mutableStateOf<String?>(null) }

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text("Surveys") },
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.Outlined.ArrowBack, contentDescription = "Back") } },
            colors = TopAppBarDefaults.topAppBarColors(containerColor = Nx.Black),
        )
        if (user == null) {
            EmptyState("Sign in to answer surveys", "Companies, NGOs, government offices and your representatives ask the people affected. Your answer is counted once and never shown with your name.", action = "Sign in", onAction = onSignIn)
            return@Column
        }
        if (s.offline) Banner("Offline · showing saved surveys", Nx.Warn)
        LazyColumn(Modifier.fillMaxSize()) {
            item {
                Text(
                    "Accounts see only totals — never who answered what.",
                    style = MaterialTheme.typography.bodySmall, color = Nx.Muted, modifier = Modifier.padding(16.dp),
                )
            }
            items(s.items, key = { it.id }) { survey ->
                SurveyCard(
                    survey = survey,
                    expanded = open == survey.id,
                    sending = s.sending == survey.id,
                    onToggle = { open = if (open == survey.id) null else survey.id },
                    onSubmit = { answers -> vm.answer(survey, answers) },
                )
            }
            if (s.loading) item { LoadingRow() }
            if (s.loaded && s.items.isEmpty()) item {
                EmptyState("No surveys for you right now", "When an account asks about something you reported or your area, it shows up here.")
            }
        }
    }
}

@Composable
private fun SurveyCard(
    survey: SurveyDto,
    expanded: Boolean,
    sending: Boolean,
    onToggle: () -> Unit,
    onSubmit: (Map<String, JsonElement>) -> Unit,
) {
    val answers = remember(survey.id) { mutableStateMapOf<String, JsonElement>() }
    Column(Modifier.fillMaxWidth().clickable(enabled = !survey.answered, onClick = onToggle).padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(survey.entity.name, style = MaterialTheme.typography.labelMedium, color = Nx.Violet)
                Text(survey.title, style = MaterialTheme.typography.titleMedium)
            }
            if (survey.answered) {
                Icon(Icons.Outlined.CheckCircle, contentDescription = "Answered", tint = Nx.Ok, modifier = Modifier.size(22.dp))
            }
        }
        if (survey.description.isNotBlank()) Text(survey.description, style = MaterialTheme.typography.bodyMedium, color = Nx.Muted)
        val meta = buildString {
            append("${survey.questions.size} question${if (survey.questions.size == 1) "" else "s"}")
            survey.closesAt?.let { append(" · open until ${java.text.SimpleDateFormat("d MMM", java.util.Locale.getDefault()).format(java.util.Date(parseTime(it)))}") }
            if (survey.answered) append(" · you answered")
        }
        Text(meta, style = MaterialTheme.typography.bodySmall, color = Nx.Muted)

        if (expanded && !survey.answered) {
            Spacer(Modifier.height(12.dp))
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                survey.questions.forEach { q -> QuestionInput(q, answers[q.id]) { v -> if (v == null) answers.remove(q.id) else answers.put(q.id, v) } }
                PillButton(if (sending) "Sending…" else "Send answers", enabled = !sending && answers.isNotEmpty()) { onSubmit(answers.toMap()) }
            }
        }
    }
    Line()
}

@Composable
private fun QuestionInput(q: SurveyQuestionDto, value: JsonElement?, onChange: (JsonElement?) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(q.text, style = MaterialTheme.typography.titleSmall)
        when (q.type) {
            "CHOICE" -> FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                q.options.forEach { option ->
                    val selected = (value as? JsonPrimitive)?.content == option
                    FilterChip(selected = selected, onClick = { onChange(if (selected) null else JsonPrimitive(option)) }, label = { Text(option) })
                }
            }
            "RATING" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val current = (value as? JsonPrimitive)?.content?.toIntOrNull()
                (1..5).forEach { n ->
                    val on = current == n
                    Text(
                        n.toString(),
                        style = MaterialTheme.typography.titleMedium,
                        color = if (on) Nx.Black else Nx.Text,
                        modifier = Modifier
                            .size(40.dp)
                            .clip(CircleShape)
                            .background(if (on) Nx.Text else Nx.Black)
                            .border(1.dp, Nx.Line, CircleShape)
                            .clickable { onChange(if (on) null else JsonPrimitive(n)) }
                            .padding(top = 8.dp),
                        textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                    )
                }
            }
            else -> {
                var text by remember(q.id) { mutableStateOf((value as? JsonPrimitive)?.content ?: "") }
                OutlinedTextField(
                    value = text,
                    onValueChange = { v -> text = v.take(500); onChange(if (text.isBlank()) null else JsonPrimitive(text.trim())) },
                    placeholder = { Text("Your answer") },
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)),
                )
            }
        }
    }
}
