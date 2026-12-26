package com.nexa.app.presentation.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.nexa.app.intelligence.Lens
import com.nexa.app.presentation.theme.Nx

data class SignalDraft(
    val postId: String?,
    val category: String,
    val severity: String,
    val title: String,
    val summary: String,
    val place: String,
    val restricted: Boolean,
)

/**
 * The explicit confirmation step between "a post" and "a signal". Lens pre-fills a guess;
 * the person decides. Nothing is sent until they press Report.
 */
@Composable
fun SignalSheet(item: FeedItem, ownPost: Boolean, onDismiss: () -> Unit, onConfirm: (SignalDraft) -> Unit) {
    val lens = remember(item.id) { Lens.analyze(item.content) }
    var category by remember { mutableStateOf(if (lens.topic in Lens.INDUSTRIES) lens.topic else "SAFETY") }
    var severity by remember { mutableStateOf(if (lens.severity == "LOW") "MODERATE" else lens.severity) }
    var title by remember { mutableStateOf(lens.suggestedTitle.take(120)) }
    var place by remember { mutableStateOf(item.place ?: "") }
    var restricted by remember { mutableStateOf(false) }
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, containerColor = Nx.Surface) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 16.dp).navigationBarsPadding(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Report this as a signal?", style = MaterialTheme.typography.headlineSmall)
            Text(
                if (ownPost) "Your post stays a post. A signal is a separate, trackable report that joins others about the same problem and is routed to a verified organisation."
                else "You're reporting what you see too. It joins other reports about the same problem — your identity is never shown to organisations or AI.",
                style = MaterialTheme.typography.bodyMedium, color = Nx.Muted,
            )
            Text("Lens suggestion: ${lens.explanation}", style = MaterialTheme.typography.bodySmall, color = Nx.Violet)

            Text("Category", style = MaterialTheme.typography.titleSmall)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Lens.INDUSTRIES.forEach { c ->
                    FilterChip(
                        selected = c == category, onClick = { category = c }, label = { Text(pretty(c)) },
                        colors = FilterChipDefaults.filterChipColors(selectedContainerColor = Nx.VioletSoft, selectedLabelColor = Nx.Text),
                    )
                }
            }
            Text("How serious?", style = MaterialTheme.typography.titleSmall)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("LOW", "MODERATE", "HIGH", "CRITICAL").forEach { s ->
                    FilterChip(selected = s == severity, onClick = { severity = s }, label = { Text(pretty(s)) })
                }
            }
            if (severity == "CRITICAL") {
                Text(
                    "If anyone is in immediate danger, call 112 now. NEXA is not an emergency service and does not dispatch help.",
                    style = MaterialTheme.typography.bodySmall, color = Nx.Danger,
                )
            }
            OutlinedTextField(value = title, onValueChange = { title = it.take(120) }, label = { Text("Short title") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = place, onValueChange = { place = it.take(80) }, label = { Text("Where? (landmark or area)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Keep report details restricted", style = MaterialTheme.typography.titleSmall)
                    Text("Only admins and the routed organisation see the text.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
                }
                Switch(checked = restricted, onCheckedChange = { restricted = it }, colors = SwitchDefaults.colors(checkedTrackColor = Nx.Violet))
            }
            PillButton(
                "Report signal",
                modifier = Modifier.fillMaxWidth(),
                enabled = title.trim().length >= 3,
            ) {
                onConfirm(SignalDraft(if (ownPost) item.id else null, category, severity, title.trim(), item.content.take(1000), place.trim(), restricted))
            }
            Text("Works offline: the report is saved on this phone and uploaded when there's a connection.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
        }
    }
}
