plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.codeconnect.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.codeconnect.mobile"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        buildConfigField("String", "CODECONNECT_URL", "\"https://codeconnect13.lovable.app/app.html\"")
    }

    buildFeatures { buildConfig = true }
}
