# -*- coding: utf-8 -*-
"""
Created on Fri Jul 24 08:55:20 2026

@author: u64746
"""

import logging
from typing import Dict, List

from .retriever_abc import RetrieverABC
from .retriever_registry import retriever_registry # Assuming you've moved the registry here
#%%
@retriever_registry.register("demo_retriever")
class DemoDataRetriever(RetrieverABC):
    """
    A mock retriever for testing and demonstration purposes.
    It returns hardcoded, predictable demo data without making any external calls.
    It is useful for testing the application's data flow and manager logic.
    """
    @property
    def description(self) -> str:
        """Provides a brief description of the retriever's purpose."""
        return "Returns static, in-memory demo data for two methods: 'get_example_data_1' and 'get_example_data_2'."

    @property
    def retrieval_methods(self) -> Dict[str, callable]:
        """
        Implements the abstract property by mapping public action names
        to their corresponding private implementation methods.
        """

        return {
            "get_example_data_1": self._get_example_data_1,
            "get_example_data_2": self._get_example_data_2,
        }

    # --- Private Implementation of Retrieval Methods ---
    def _get_example_data_1(self, **kwargs) -> Dict:
        """
        Simulates fetching a single user's profile by their ID.
        Returns a dictionary representing the user.
        """
        logging.info(f"DEMO RETRIEVER: Simulating fetch")

        # Return a consistent, hardcoded dictionary for testing.
        return {'example data 1':1}

    def _get_example_data_2(self, region: str = 'all', **kwargs) -> List[Dict]:
        """
        Simulates fetching a list of suppliers, with an optional region filter.
        Returns a list of dictionaries.
        """
        logging.info(f"DEMO RETRIEVER: Simulating fetch for suppliers in region: '{region}'")

        all_suppliers = [
            {"supplier_id": "S-101", "name": "Global Parts Inc.", "region": "NA"},
            {"supplier_id": "S-202", "name": "Euro Components GmbH", "region": "EU"},
            {"supplier_id": "S-303", "name": "Asia Pacific Materials", "region": "APAC"},
            {"supplier_id": "S-404", "name": "North American Logistics", "region": "NA"},
        ]

        if region != 'all':
            # If a region is specified, filter the list.
            return [s for s in all_suppliers if s['region'] == region]

        # Otherwise, return the full list.
        return all_suppliers


# --- Example Usage ---
# You can run this file directly to test the class.
# In a real scenario, the retrieval_manager would perform these steps.

if __name__ == "__main__":
    # Configure basic logging to see the output
    logging.basicConfig(level=logging.INFO)

    # 1. Instantiate the retriever (your manager would do this)
    demo_retriever_instance = DemoDataRetriever()

    # --- Test 1: Call the 'get_example_data_1' method ---
    print("\n--- Testing 'get_example_data_1' ---")
    user_config = {"user_id": 123}
    user_data = demo_retriever_instance.fetch_data(method="get_example_data_1", config=user_config)
    print("Received Data:")
    print(user_data)

    # --- Test 2: Call the 'get_example_data_2' method with a filter ---
    print("\n--- Testing 'get_example_data_2' (filtered) ---")
    supplier_config_na = {"region": "NA"}
    supplier_data_na = demo_retriever_instance.fetch_data(method="get_example_data_2", config=supplier_config_na)
    print("Received Data (NA):")
    print(supplier_data_na)

    # --- Test 3: Call the 'get_example_data_2' method with no filter ---
    print("\n--- Testing 'get_example_data_2' (all) ---")
    supplier_config_all = {} # Empty config uses the default 'all'
    supplier_data_all = demo_retriever_instance.fetch_data(method="get_example_data_2", config=supplier_config_all)
    print("Received Data (All):")
    print(supplier_data_all)

    # --- Test 4: Check that the ABC properties work ---
    print("\n--- Verifying ABC Properties ---")
    print(f"Supported Methods: {demo_retriever_instance.supported_methods}")
    print(f"Description: {demo_retriever_instance.description}")
