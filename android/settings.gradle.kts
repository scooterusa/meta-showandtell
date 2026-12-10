pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral() // the Meta Wearables toolkit and the WebRTC library both come from Maven Central
    }
}
rootProject.name = "ShowAndTellGlasses"
include(":app")
