<template>
  <div class="min-h-screen bg-surface text-ink-800">
    <NavBar />
    <HeroSection />
    <FeatureSection />
    <ArchitectureSection />
    <ComparisonSection />
    <QuickStartSection />
    <TechStackSection />
    <FooterSection />
  </div>
</template>

<script setup>
import NavBar from './components/NavBar.vue'
import HeroSection from './components/HeroSection.vue'
import FeatureSection from './components/FeatureSection.vue'
import ArchitectureSection from './components/ArchitectureSection.vue'
import ComparisonSection from './components/ComparisonSection.vue'
import QuickStartSection from './components/QuickStartSection.vue'
import TechStackSection from './components/TechStackSection.vue'
import FooterSection from './components/FooterSection.vue'
</script>
