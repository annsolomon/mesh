package com.nexa.app.presentation

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.nexa.app.di.ServiceLocator
import com.nexa.app.presentation.alerts.NotificationsScreen
import com.nexa.app.presentation.auth.AuthScreen
import com.nexa.app.presentation.cases.CaseDetailScreen
import com.nexa.app.presentation.cases.CasesScreen
import com.nexa.app.presentation.components.FeedItem
import com.nexa.app.presentation.components.NxIcons
import com.nexa.app.presentation.compose.ComposeScreen
import com.nexa.app.presentation.explore.ExploreScreen
import com.nexa.app.presentation.home.HomeScreen
import com.nexa.app.presentation.mesh.MeshScreen
import com.nexa.app.presentation.post.PostDetailScreen
import com.nexa.app.presentation.profile.ProfileScreen
import com.nexa.app.presentation.settings.SettingsScreen
import com.nexa.app.presentation.surveys.SurveysScreen
import com.nexa.app.presentation.theme.Nx
import kotlinx.coroutines.launch
import java.net.URLEncoder

private object Routes {
    const val AUTH = "auth"
    const val HOME = "home"
    const val EXPLORE = "explore"
    const val CASES = "cases"
    const val MESH = "mesh"
    const val ALERTS = "alerts"
    const val SETTINGS = "settings"
    const val SURVEYS = "surveys"
    const val COMPOSE = "compose?replyTo={replyTo}&name={name}"
    const val POST = "post/{id}"
    const val CASE = "case/{id}"
    const val PROFILE = "profile/{handle}"

    fun compose(replyTo: String? = null, name: String? = null) =
        "compose?replyTo=${enc(replyTo ?: "")}&name=${enc(name ?: "")}"
    fun post(id: String) = "post/${enc(id)}"
    fun case(id: String) = "case/${enc(id)}"
    fun profile(handle: String) = "profile/${enc(handle)}"
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
}

private data class Tab(val route: String, val label: String, val icon: ImageVector)

private val tabs = listOf(
    Tab(Routes.HOME, "Home", Icons.Outlined.Home),
    Tab(Routes.EXPLORE, "Explore", NxIcons.Pulse),
    Tab(Routes.CASES, "Cases", NxIcons.Cases),
    Tab(Routes.MESH, "Mesh", NxIcons.Mesh),
    Tab(Routes.ALERTS, "Alerts", Icons.Outlined.Notifications),
)

@Composable
fun NexaRoot(locator: ServiceLocator, onRequestPermissions: () -> Unit) {
    val nav = rememberNavController()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val user by locator.session.user.collectAsState()
    val offlineOnly by locator.session.offlineOnly.collectAsState()
    val gate = user == null && !offlineOnly
    val backStack by nav.currentBackStackEntryAsState()
    val route = backStack?.destination?.route
    val showChrome = route in tabs.map { it.route }

    // Decided once: changing a NavHost's start destination later would reset the back stack.
    val startAtAuth = remember { gate }
    val leaveAuth: () -> Unit = {
        if (nav.currentDestination?.route == Routes.AUTH) {
            if (nav.previousBackStackEntry != null) nav.popBackStack()
            else nav.navigate(Routes.HOME) { popUpTo(Routes.AUTH) { inclusive = true } }
        }
    }
    // Leave the sign-in screen as soon as the person is signed in.
    LaunchedEffect(user?.id) { if (user != null) leaveAuth() }

    val snack: (String) -> Unit = { msg -> scope.launch { snackbar.currentSnackbarData?.dismiss(); snackbar.showSnackbar(msg) } }

    CompositionLocalProvider(LocalLocator provides locator, LocalSnack provides snack) {
        Scaffold(
            containerColor = Nx.Black,
            contentWindowInsets = WindowInsets.navigationBars,
            snackbarHost = { SnackbarHost(snackbar) { Snackbar(it, containerColor = Nx.Violet, contentColor = Color.White) } },
            floatingActionButton = {
                if (route == Routes.HOME) {
                    FloatingActionButton(onClick = { nav.navigate(Routes.compose()) }, containerColor = Nx.Violet, contentColor = Color.White) {
                        Icon(Icons.Outlined.Add, contentDescription = "New post")
                    }
                }
            },
            bottomBar = { if (showChrome) BottomBar(nav, route) },
        ) { padding ->
            Box(Modifier.fillMaxSize().padding(padding)) {
                NexaNavHost(
                    nav, startAtAuth = startAtAuth, onRequestPermissions = onRequestPermissions,
                    onOffline = { locator.session.continueOffline(); leaveAuth() },
                )
            }
        }
    }
}

@Composable
private fun BottomBar(nav: NavHostController, route: String?) {
    NavigationBar(containerColor = Nx.Black, tonalElevation = 0.dp) {
        tabs.forEach { t ->
            NavigationBarItem(
                selected = route == t.route,
                onClick = {
                    nav.navigate(t.route) {
                        popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                        launchSingleTop = true
                        restoreState = true
                    }
                },
                icon = { Icon(t.icon, contentDescription = t.label) },
                label = { Text(t.label) },
                colors = NavigationBarItemDefaults.colors(
                    selectedIconColor = Nx.Text, selectedTextColor = Nx.Text,
                    unselectedIconColor = Nx.Muted, unselectedTextColor = Nx.Muted,
                    indicatorColor = Nx.VioletSoft,
                ),
            )
        }
    }
}

@Composable
private fun NexaNavHost(nav: NavHostController, startAtAuth: Boolean, onRequestPermissions: () -> Unit, onOffline: () -> Unit) {
    val openPost: (FeedItem) -> Unit = { nav.navigate(Routes.post(it.id)) }
    val openProfile: (String) -> Unit = { nav.navigate(Routes.profile(it)) }
    val openCase: (String) -> Unit = { nav.navigate(Routes.case(it)) }
    val reply: (FeedItem) -> Unit = { nav.navigate(Routes.compose(it.id, it.authorName)) }
    val signIn: () -> Unit = { nav.navigate(Routes.AUTH) }
    val back: () -> Unit = { nav.popBackStack() }
    val openRef: (String) -> Unit = { ref ->
        val (kind, id) = ref.substringBefore(':') to ref.substringAfter(':')
        when (kind) {
            "case" -> openCase(id)
            "post" -> nav.navigate(Routes.post(id))
            "user" -> openProfile(id)
            "entity" -> nav.navigate(Routes.SETTINGS)
            "survey" -> nav.navigate(Routes.SURVEYS)
        }
    }

    NavHost(navController = nav, startDestination = if (startAtAuth) Routes.AUTH else Routes.HOME) {
        composable(Routes.AUTH) { AuthScreen(onOpenSettings = { nav.navigate(Routes.SETTINGS) }, onOffline = onOffline) }
        composable(Routes.HOME) {
            HomeScreen(
                onOpenPost = openPost, onOpenProfile = openProfile, onOpenCase = openCase, onReply = reply,
                onOpenSettings = { nav.navigate(Routes.SETTINGS) }, onOpenMesh = { nav.navigate(Routes.MESH) },
            )
        }
        composable(Routes.EXPLORE) { ExploreScreen(onOpenPost = openPost, onOpenProfile = openProfile, onOpenCase = openCase) }
        composable(Routes.CASES) { CasesScreen(onOpenCase = openCase) }
        composable(Routes.MESH) { MeshScreen(onBack = back, onRequestPermissions = onRequestPermissions) }
        composable(Routes.ALERTS) { NotificationsScreen(onOpenRef = openRef, onSignIn = signIn, onOpenSurveys = { nav.navigate(Routes.SURVEYS) }) }
        composable(Routes.SURVEYS) { SurveysScreen(onBack = back, onSignIn = signIn) }
        composable(Routes.SETTINGS) { SettingsScreen(onBack = back, onSignIn = signIn) }
        composable(
            Routes.COMPOSE,
            arguments = listOf(
                navArgument("replyTo") { type = NavType.StringType; defaultValue = "" },
                navArgument("name") { type = NavType.StringType; defaultValue = "" },
            ),
        ) { entry ->
            val replyTo = entry.arguments?.getString("replyTo")?.takeIf { it.isNotBlank() }
            val name = entry.arguments?.getString("name")?.takeIf { it.isNotBlank() }
            ComposeScreen(replyTo = replyTo, replyingToName = name, onClose = back)
        }
        composable(Routes.POST, arguments = listOf(navArgument("id") { type = NavType.StringType })) { entry ->
            PostDetailScreen(
                id = entry.arguments?.getString("id").orEmpty(),
                onBack = back, onOpenPost = openPost, onOpenProfile = openProfile, onOpenCase = openCase, onReply = reply,
            )
        }
        composable(Routes.CASE, arguments = listOf(navArgument("id") { type = NavType.StringType })) { entry ->
            CaseDetailScreen(
                id = entry.arguments?.getString("id").orEmpty(),
                onBack = back, onOpenPost = { nav.navigate(Routes.post(it)) }, onSignIn = signIn,
            )
        }
        composable(Routes.PROFILE, arguments = listOf(navArgument("handle") { type = NavType.StringType })) { entry ->
            ProfileScreen(
                handle = entry.arguments?.getString("handle").orEmpty(),
                onBack = back, onOpenPost = openPost, onOpenCase = openCase, onEdit = { nav.navigate(Routes.SETTINGS) },
            )
        }
    }
}
